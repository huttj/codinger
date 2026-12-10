// Calls that send no assistant message to the stream: a compaction's summary call, and the last
// output tokens of a reply (the stream sends a message before its last tokens are counted). Their
// tokens show only in the modelUsage of a `result`, which adds up all the calls of the
// conversation so far. Claude Code also writes that total to the transcript, as a `cost-state`
// line at the end of each turn, and a resumed process starts its total from the last one.
//
// Gap keeps, by model, the tokens that the assistant messages counted (seen) and the tokens that
// earlier results added or that were in the total before (added). What a result's total holds
// beyond both is the hidden calls' tokens.
//
// Until December 2026 Codinger counted none of these calls. backfillCompactSpend adds the
// compactions from before that once, from the transcripts.

import fs from 'node:fs'
import path from 'node:path'
import { DATA, readEvents } from './store.ts'
import { ARCHIVE, files, readLines } from './archive.ts'
import { PROJECTS } from './meter.ts'
import { firstPass } from './usage.ts'
import { costOf, WEEK } from '../shared/prices.ts'
import type { SessionMeta } from '../shared/types.ts'

// input, 5-minute cache write, 1-hour cache write, cache read, output.
export type Tok = [number, number, number, number, number]
export type Gap = { seen: Record<string, Tok>; added: Record<string, Tok> }

const ZERO: Tok = [0, 0, 0, 0, 0]
// "claude-opus-5-5[1m]" and "claude-opus-5-5" are one model.
const norm = (model: string) => model.replace(/\[.*\]$/, '')

export function tokOf(u: any): Tok {
  const cc = u.cache_creation ?? {}
  const w1h = cc.ephemeral_1h_input_tokens ?? 0
  const w5 = cc.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h)
  return [u.input_tokens ?? 0, w5, w1h, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0]
}

// In the form of an API call's usage, for costOf and usageTokens.
export const usageOf = (t: Tok) => ({
  input_tokens: t[0], cache_creation_input_tokens: t[1] + t[2],
  cache_creation: { ephemeral_5m_input_tokens: t[1], ephemeral_1h_input_tokens: t[2] },
  cache_read_input_tokens: t[3], output_tokens: t[4],
})

// A result's (or a cost-state line's) modelUsage, by model.
export function totalsOf(mu: any): Record<string, Tok> {
  const out: Record<string, Tok> = {}
  for (const [k, u] of Object.entries<any>(mu ?? {})) {
    if (!u || typeof u.inputTokens !== 'number') continue
    const w1h = u.cacheCreationEphemeral1hInputTokens ?? 0
    const w5 = u.cacheCreationEphemeral5mInputTokens ?? Math.max(0, (u.cacheCreationInputTokens ?? 0) - w1h)
    const model = norm(u.canonicalModel ?? k)
    out[model] = add(out[model] ?? ZERO, [u.inputTokens, w5, w1h, u.cacheReadInputTokens ?? 0, u.outputTokens ?? 0])
  }
  return out
}

const add = (a: Tok, b: Tok) => a.map((x, i) => x + b[i]) as Tok
const minus = (a: Tok, b: Tok) => a.map((x, i) => x - b[i]) as Tok
const covers = (a: Tok, b: Tok) => a.every((x, i) => x >= b[i])

// An assistant message's tokens, as its lines come in: count only what grew since was.
export function see(g: Gap, model: string, now: Tok, was?: Tok) {
  const k = norm(model)
  g.seen[k] = add(g.seen[k] ?? ZERO, was ? now.map((x, i) => Math.max(0, x - was[i])) as Tok : now)
}

// The total so far, from the start: what was in it before this process (the last cost-state of a
// resumed conversation) counts as added. A process that started from zero has a total smaller than
// that: then nothing was in it.
export function startGap(g: Gap, totals: Record<string, Tok>, before: Record<string, Tok> | null) {
  const from = before && Object.entries(before).every(([k, t]) => covers(totals[k] ?? ZERO, t)) ? before : {}
  for (const [k, t] of Object.entries(from)) g.added[k] = add(g.added[k] ?? ZERO, t)
}

// The tokens of the hidden calls in a result's totals, by model; they count as added from now on.
// A field the messages counted ahead of the total (a message before its call ended) adds nothing.
export function gapOf(g: Gap, totals: Record<string, Tok>): [string, Tok][] {
  const out: [string, Tok][] = []
  for (const [k, t] of Object.entries(totals)) {
    // A total smaller than before started again (a new conversation in the process): start from it.
    if (!covers(t, g.added[k] ?? ZERO)) { g.seen[k] = ZERO; g.added[k] = t; continue }
    const d = minus(minus(t, g.seen[k] ?? ZERO), g.added[k] ?? ZERO).map((x) => Math.max(0, x)) as Tok
    if (!d.some((x) => x > 0)) continue
    g.added[k] = add(g.added[k] ?? ZERO, d)
    out.push([k, d])
  }
  return out
}

// A process that Codinger picked up after a restart, with no Gap handed on: its first result only
// sets what was counted.
export function baseGap(g: Gap, totals: Record<string, Tok>) {
  for (const [k, t] of Object.entries(totals)) g.added[k] = minus(t, g.seen[k] ?? ZERO).map((x) => Math.max(0, x)) as Tok
}

// The last cost-state line of a conversation's transcript: what a resumed process starts from.
// It is near the end, so read the file from the end.
export async function lastCostState(csid: string): Promise<Record<string, Tok> | null> {
  let file: string | null = null
  for (const d of await fs.promises.readdir(PROJECTS).catch(() => [] as string[])) {
    const f = path.join(PROJECTS, d, `${csid}.jsonl`)
    if (fs.existsSync(f)) { file = f; break }
  }
  if (!file) return null
  const fh = await fs.promises.open(file, 'r').catch(() => null)
  if (!fh) return null
  try {
    const size = (await fh.stat()).size, step = 1 << 20
    let end = size, rest = ''
    while (end > 0 && size - end < 32 * step) {
      const from = Math.max(0, end - step), buf = Buffer.alloc(end - from)
      await fh.read(buf, 0, buf.length, from)
      const text = buf.toString('utf8') + rest
      const lines = text.split('\n')
      rest = from > 0 ? lines.shift() ?? '' : ''
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].startsWith('{"type":"cost-state"')) continue
        try { return totalsOf(JSON.parse(lines[i]).modelUsage) } catch { /* a cut line */ }
      }
      end = from
    }
    return null
  } finally { await fh.close() }
}

const DONE = path.join(DATA, 'compact-spend.json')
const HOUR = 3_600_000

type Call = { t: number; model: string; tok: Tok }

// The compactions of one conversation's transcript (and its subagents'), from before `until`:
// for each, the hidden tokens between the cost-state lines around it.
async function compactions(main: string, until: number): Promise<{ t: number; model: string; tok: Tok }[]> {
  const states: { line: number; t: number; totals: Record<string, Tok> }[] = []
  const bounds: { line: number; t: number }[] = []
  const calls = new Map<string, Call & { line: number; out: number }>()
  let n = 0, lastT = 0
  const take = (lines: string[], sub: boolean) => {
    for (const line of lines) {
      n++
      const ct = line.startsWith('{"type":"cost-state"'), cb = line.includes('"compact_boundary"'), ca = line.includes('"usage"') && line.includes('"assistant"')
      if (!ct && !cb && !ca) continue
      let x: any
      try { x = JSON.parse(line) } catch { continue }
      const t = Date.parse(x.timestamp) || lastT
      if (t) lastT = t
      if (sub) {
        // A subagent's calls are in the conversation's total too.
        if (x.type !== 'assistant' || !x.message?.usage || !x.message.id || x.message.model === '<synthetic>') continue
        const prev = calls.get(x.message.id), out = x.message.usage.output_tokens ?? 0
        if (!prev || out >= prev.out) calls.set(x.message.id, { t, line: -1, out, model: norm(x.message.model), tok: tokOf(x.message.usage) })
      } else if (ct) states.push({ line: n, t: lastT, totals: totalsOf(x.modelUsage) })
      else if (x.type === 'system' && x.subtype === 'compact_boundary') bounds.push({ line: n, t })
      else if (x.type === 'assistant' && x.message?.usage && x.message.id && x.message.model !== '<synthetic>') {
        const prev = calls.get(x.message.id), out = x.message.usage.output_tokens ?? 0
        if (!prev || out >= prev.out) calls.set(x.message.id, { t, line: n, out, model: norm(x.message.model), tok: tokOf(x.message.usage) })
      }
    }
  }
  await readLines(main, 0, (b) => take(b, false)).catch(() => 0)
  if (!bounds.length) return []
  const subs = await files(main.replace(/\.jsonl$/, ''), 4)
  for (const f of subs) await readLines(f, 0, (b) => take(b, true)).catch(() => 0)
  const out: { t: number; model: string; tok: Tok }[] = []
  for (const b of bounds) {
    if (!(b.t < until)) continue
    const before = states.findLast((s) => s.line < b.line), after = states.find((s) => s.line > b.line)
    if (!before || !after) continue
    // Not one total: a new process that did not start from the last one.
    if (!Object.entries(before.totals).every(([k, t]) => covers(after.totals[k] ?? ZERO, t))) continue
    // Another compaction in the same span: the hidden tokens are both, so leave them.
    if (bounds.some((o) => o !== b && o.line > before.line && o.line < after.line)) continue
    const seen: Record<string, Tok> = {}
    for (const c of calls.values()) {
      const inSpan = c.line >= 0 ? c.line > before.line && c.line < after.line : c.t > before.t && c.t <= after.t
      if (inSpan) seen[c.model] = add(seen[c.model] ?? ZERO, c.tok)
    }
    for (const [k, t] of Object.entries(after.totals)) {
      const d = minus(minus(t, before.totals[k] ?? ZERO), seen[k] ?? ZERO).map((x) => Math.max(0, x)) as Tok
      if (d.some((x) => x > 0)) out.push({ t: b.t, model: k, tok: d })
    }
  }
  return out
}

// Once: the compactions before this fix, added to each session's spend, at the hour they ran.
// Only those after the session's spend began. Codinger's copy of the transcripts keeps the ones
// that Claude Code deleted.
export async function backfillCompactSpend(metas: SessionMeta[], changed: () => void, until: number) {
  if (fs.existsSync(DONE)) return
  // The copy is up to date after the ledger's first pass.
  await firstPass
  const mains = new Map<string, string>()
  for (const p of await fs.promises.readdir(ARCHIVE).catch(() => [] as string[]))
    for (const f of await fs.promises.readdir(path.join(ARCHIVE, p)).catch(() => [] as string[]))
      if (f.endsWith('.jsonl')) mains.set(f.slice(0, -6), path.join(ARCHIVE, p, f))
  const added: Record<string, number> = {}
  for (const m of metas) {
    if (!m.spend || m.provider) continue
    const csids = new Set([m.claudeSessionId, ...readEvents(m.id).map((e) => (e as { csid?: string }).csid)].filter((x): x is string => !!x))
    const now = Date.now(), s = m.spend, hours = new Map(s.hours ?? [])
    let usd = 0
    for (const c of csids) {
      const main = mains.get(c)
      if (!main) continue
      for (const x of await compactions(main, until)) {
        if (x.t < s.since) continue
        const cost = costOf(usageOf(x.tok), x.model)
        usd += cost
        const h = Math.floor(x.t / HOUR) * HOUR
        if (h > now - WEEK - HOUR) hours.set(h, (hours.get(h) ?? 0) + cost)
      }
    }
    if (!usd) continue
    m.spend = { ...s, usd: s.usd + usd, hours: [...hours].sort((a, b) => a[0] - b[0]) }
    added[m.id] = Math.round(usd * 100) / 100
  }
  fs.writeFileSync(DONE, JSON.stringify({ at: Date.now(), until, added }, null, 1))
  changed()
}
