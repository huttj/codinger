// What each artifact cost, from the transcripts of the sessions that worked on it
// (Codinger's copy, server/archive.ts): in dollars at API prices and in tokens, for
// each version and in total.
//
// The rule, by turn. A turn runs from a prompt to the next prompt of the session.
// A turn works on an artifact when one of its tool calls (its subagents' calls too)
// writes into the artifact's folder (Write, Edit, MultiEdit, NotebookEdit), names
// the folder in a Bash command, or shows the artifact (show_artifact). All the
// calls of that turn count for the artifact: the reasoning, the reads and the
// tries around the change are part of the work on it. A turn that works on more
// than one artifact counts for each in equal parts. Turns that do not touch it do
// not count, also when they prepared the work (a search before the turn that
// writes the page). Only the sessions that changed or showed the artifact count
// (its record, server/artifacts.ts): a session that only looked into its folder
// with Bash (work on Codinger itself, a search across artifacts) does not.
//
// A turn counts for the last version made in it (versions[].at: when a version
// was made or last updated, from the turn's start to a minute after its last
// call), or else for the next version, which its work led to. A turn after the
// newest version counts in the total only.
//
// Each session's turns are kept in artifact-costs.json, with the sizes of the
// files they came from; a session is read again only when its files grew. The
// copy of the transcripts is brought up to date every 10 minutes (server/usage.ts),
// so the newest turns show up to 10 minutes late.

import fs from 'node:fs'
import path from 'node:path'
import { DATA, eventsFile, readEvents } from './store.ts'
import { ARCHIVE, readLines } from './archive.ts'
import { isPrompt } from './meter.ts'
import { claudeIdsOf } from './usage.ts'
import { costOf } from '../shared/prices.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import type { ArtifactCost } from '../shared/artifacts.ts'

const FILE = path.join(DATA, 'artifact-costs.json')
const CHECK = 5 * 60_000

// One turn that worked on artifacts: its start (the prompt) and its last call. key: its first
// call's message id, so that a turn a fork copied into another session counts once.
type Turn = { t: number; end: number; key: string; arts: string[]; usd: number; tok: number }
type Saved = { v: 2; sessions: Record<string, { key: string; turns: Turn[] }> }
let saved: Saved = readSafe<Saved>(FILE, (raw) => { const x = JSON.parse(raw); if (x?.v !== 2) throw new Error('old format'); return x }) ?? { v: 2, sessions: {} }
const SLACK = 60_000

// Tokens of a call, as for every session (shared/types.ts SessionMeta.tokens): new input,
// cache writes, cache reads and output.
const tokensOf = (u: any) => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0)

// The artifacts a tool call works on: all the names it gives, also of artifacts that are gone
// (artifactCosts leaves those out).
const FOLDER = /\.codinger\/artifacts\/([a-z0-9][a-z0-9-]*)/g
function artsOf(b: any, cwd: string | undefined): string[] {
  const name = String(b.name ?? ''), x = b.input ?? {}
  if (/show_artifact$/.test(name)) return typeof x.name === 'string' && x.name ? [x.name] : []
  let text = ''
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) {
    const f = x.file_path ?? x.notebook_path
    if (typeof f === 'string') text = cwd ? path.resolve(cwd, f) : f
  } else if (name === 'Bash' && typeof x.command === 'string') text = x.command
  return [...new Set([...text.matchAll(FOLDER)].map((m) => m[1]))]
}

// Claude Code session id → its files in the copy: the transcript (and older copies of it), and its subagents'.
async function index(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  const add = (id: string, f: string) => out.set(id, [...out.get(id) ?? [], f])
  for (const p of await fs.promises.readdir(ARCHIVE).catch(() => [] as string[])) {
    const dir = path.join(ARCHIVE, p)
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
      const m = /^([0-9a-f-]{36})(\.\d+)?\.jsonl$/.exec(e.name)
      if (e.isFile() && m) add(m[1], path.join(dir, e.name))
      else if (e.isDirectory() && /^[0-9a-f-]{36}$/.test(e.name)) {
        const sub = path.join(dir, e.name, 'subagents')
        for (const f of await fs.promises.readdir(sub).catch(() => [] as string[])) if (f.endsWith('.jsonl')) add(e.name, path.join(sub, f))
      }
    }
  }
  return out
}

// A Codinger session's Claude Code sessions: those the ledger knows, and those its messages name.
// Its events are read again only when they grew.
const fromEvents = new Map<string, { size: number; ids: string[] }>()
export function csidsOf(sid: string): string[] {
  const size = (() => { try { return fs.statSync(eventsFile(sid)).size } catch { return 0 } })()
  let e = fromEvents.get(sid)
  if (e?.size !== size) {
    e = { size, ids: [...new Set(readEvents(sid).map((x) => (x as { csid?: string }).csid).filter((x): x is string => !!x))] }
    fromEvents.set(sid, e)
  }
  return [...new Set([...claudeIdsOf(sid), ...e.ids])]
}

// The same with the one it is in now, which may have no messages yet. A fresh start (server/fresh.ts),
// a /clear and a rewind each start another conversation in the session.
export const conversationsOf = (m: { id: string; claudeSessionId: string }) => [...new Set([m.claudeSessionId, ...csidsOf(m.id)].filter(Boolean))]

// The turns of one session that worked on artifacts.
async function readSession(files: string[]): Promise<Turn[]> {
  const calls = new Map<string, { t: number; usd: number; tok: number }>()
  const prompts: number[] = []
  const touches: { t: number; arts: string[] }[] = []
  for (const f of files) {
    const sub = f.includes(`${path.sep}subagents${path.sep}`)
    await readLines(f, 0, (lines) => {
      for (const line of lines) {
        const user = line.includes('"type":"user"')
        if (!user && !line.includes('"type":"assistant"')) continue
        if (user && (sub || line.includes('"tool_result"'))) continue
        let x: any
        try { x = JSON.parse(line) } catch { continue }
        const t = Date.parse(x.timestamp)
        if (!t) continue
        if (x.type === 'user') { if (isPrompt(x)) prompts.push(t); continue }
        const msg = x.message
        if (x.type !== 'assistant' || !msg?.id || msg.model === '<synthetic>') continue
        for (const b of Array.isArray(msg.content) ? msg.content : []) {
          if (b?.type !== 'tool_use') continue
          const arts = artsOf(b, x.cwd)
          if (arts.length) touches.push({ t, arts })
        }
        // A message's blocks come as separate lines with the usage so far, and a fork copies them: keep the largest.
        if (!msg.usage) continue
        const usd = costOf(msg.usage, msg.model)
        const prev = calls.get(msg.id)
        if (!prev || usd > prev.usd) calls.set(msg.id, { t: prev?.t ?? t, usd, tok: tokensOf(msg.usage) })
      }
    }).catch(() => 0)
  }
  if (!touches.length) return []
  const starts = [...new Set(prompts)].sort((a, b) => a - b)
  // The turn a time falls in: the last prompt at or before it.
  const turnOf = (t: number) => {
    let lo = 0, hi = starts.length - 1, at = -1
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= t) { at = mid; lo = mid + 1 } else hi = mid - 1 }
    return at
  }
  const turns = new Map<number, Turn>()
  for (const x of touches) {
    const i = turnOf(x.t)
    if (i < 0) continue
    const turn = turns.get(i) ?? { t: starts[i], end: starts[i], key: '', arts: [], usd: 0, tok: 0 }
    turn.arts = [...new Set([...turn.arts, ...x.arts])]
    turns.set(i, turn)
  }
  const first = new Map<number, number>()
  for (const [id, c] of calls) {
    const i = turnOf(c.t), turn = turns.get(i)
    if (!turn) continue
    turn.usd += c.usd; turn.tok += c.tok; turn.end = Math.max(turn.end, c.t)
    if (c.t < (first.get(i) ?? Infinity)) { first.set(i, c.t); turn.key = id }
  }
  return [...turns.values()].filter((t) => t.key).map((t) => ({ ...t, usd: Math.round(t.usd * 1e4) / 1e4 }))
}

type Want = { name: string; sids: string[]; versions: { n: number; at: number }[] }
let checked = 0, busy = false, last: Want[] = []
let onChange = () => {}
export function artifactCostsChanged(f: () => void) { onChange = f }

// Read again the sessions whose files changed since their turns were kept.
async function refresh(want: Want[]) {
  if (busy) return
  busy = true
  try {
    const files = await index()
    let changed = false
    for (const sid of new Set(want.flatMap((w) => w.sids))) {
      const mine = csidsOf(sid).flatMap((c) => files.get(c) ?? []).sort()
      const sizes = await Promise.all(mine.map((f) => fs.promises.stat(f).then((s) => s.size, () => 0)))
      const key = mine.map((f, i) => `${path.basename(f)}:${sizes[i]}`).join(',')
      if (saved.sessions[sid]?.key === key) continue
      saved.sessions[sid] = { key, turns: await readSession(mine) }
      changed = true
    }
    if (changed) { writeSafeQuiet(FILE, JSON.stringify(saved)); onChange() }
  } finally { busy = false; checked = Date.now() }
}

// What each artifact cost, from the turns kept (a check of the files starts in the background
// every 5 minutes at most).
export function artifactCosts(want: Want[]): Map<string, ArtifactCost> {
  last = want
  if (!busy && Date.now() - checked > CHECK) void refresh(want)
  const out = new Map<string, ArtifactCost>()
  const seen = new Set<string>()
  const turns = Object.entries(saved.sessions).flatMap(([sid, s]) => s.turns.map((t) => ({ ...t, sid }))).sort((a, b) => a.t - b.t)
  const by = new Map(want.map((w) => [w.name, { ...w, sids: new Set(w.sids) }]))
  for (const turn of turns) {
    if (seen.has(turn.key)) continue
    seen.add(turn.key)
    // Artifacts that are gone, and those whose record does not have the session, do not count.
    const arts = turn.arts.filter((n) => by.get(n)?.sids.has(turn.sid))
    const share = 1 / arts.length
    for (const name of arts) {
      const w = by.get(name)!
      const c = out.get(name) ?? { usd: 0, tokens: 0, versions: {} }
      c.usd += turn.usd * share; c.tokens += Math.round(turn.tok * share)
      const v = w.versions.findLast((x) => x.at >= turn.t && x.at <= turn.end + SLACK) ?? w.versions.find((x) => x.at >= turn.t)
      if (v) { const x = (c.versions[v.n] ??= { usd: 0, tokens: 0 }); x.usd += turn.usd * share; x.tokens += Math.round(turn.tok * share) }
      out.set(name, c)
    }
  }
  return out
}

// At start: read the sessions once the copy is there, without waiting for a list.
export function startArtifactCosts(want: () => Want[]) {
  setTimeout(() => void refresh(last.length ? last : want()), 60_000).unref()
}
