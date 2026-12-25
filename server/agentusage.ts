// What sessions on other agent CLIs use: their tokens, and their accounts' plan limits.
// Claude Code sessions are counted from Claude Code's own transcripts (server/spend.ts,
// server/meter.ts). The other CLIs keep no such files that Codinger can read, so their bridges
// report each turn's tokens (Codex thread/tokenUsage/updated, ACP session/prompt usage), and
// Codinger keeps them in agent-usage/<session id>.jsonl. Codinger has no prices for these
// models, so it counts tokens, not dollars.
//
// Plan limits: Codex reports its account's 5-hour and weekly windows (account/rateLimits);
// Antigravity prints them (`agy usage`); Copilot CLI reports none. Each counts every use of the
// account, also outside Codinger. Codinger keeps the reports of the last 8 days, so that it can
// say how far a limit moved since a time.

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { DATA } from './store.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import type { AgentLimits, AgentTokens } from '../shared/types.ts'
import type { ProviderId } from '../shared/providers.ts'

const DIR = path.join(DATA, 'agent-usage')
const LIMITS = path.join(DATA, 'agent-limits.json')
const KEEP = 8 * 24 * 3600_000

export const NO_TOKENS: AgentTokens = { calls: 0, input: 0, read: 0, write: 0, output: 0, reasoning: 0 }
const KEYS = ['calls', 'input', 'read', 'write', 'output', 'reasoning'] as const

export function addTokens(a: AgentTokens, b: AgentTokens): AgentTokens {
  const o = { ...a }
  for (const k of KEYS) o[k] = (a[k] ?? 0) + (b[k] ?? 0)
  return o
}

// ---- tokens -------------------------------------------------------------------

type Line = AgentTokens & { t: number; model?: string; usd?: number }

// usd: at API prices (server/agentprices.ts); null when Codinger has no price for the model.
export function recordTokens(sid: string, model: string | null | undefined, d: AgentTokens, usd: number | null = null) {
  if (!KEYS.some((k) => k !== 'calls' && d[k] > 0)) return
  try {
    fs.mkdirSync(DIR, { recursive: true })
    fs.appendFileSync(path.join(DIR, `${sid}.jsonl`), JSON.stringify({ t: Date.now(), ...(model ? { model } : {}), ...d, ...(usd != null ? { usd: Math.round(usd * 1e6) / 1e6 } : {}) }) + '\n')
  } catch (e) { console.error('agent usage', (e as Error).message) }
}

// The tokens of a session's turns since a time, their dollars where priced, and both by model.
// unpriced: turns with no price.
export function tokensSince(sid: string, since = 0): AgentTokens & { usd: number; unpriced: number; models: Record<string, { tokens: number; usd: number }> } {
  let t: AgentTokens = { ...NO_TOKENS }
  let usd = 0, unpriced = 0
  const models: Record<string, { tokens: number; usd: number }> = {}
  let text = ''
  try { text = fs.readFileSync(path.join(DIR, `${sid}.jsonl`), 'utf8') } catch { return { ...t, usd, unpriced, models } }
  for (const l of text.split('\n')) {
    if (!l.trim()) continue
    let x: Line
    try { x = JSON.parse(l) } catch { continue }
    if (x.t < since) continue
    t = addTokens(t, x)
    if (x.usd != null) usd += x.usd; else unpriced++
    const m = (models[x.model ?? 'unknown model'] ??= { tokens: 0, usd: 0 })
    m.tokens += x.input + x.read + x.write + x.output
    m.usd += x.usd ?? 0
  }
  return { ...t, usd, unpriced, models }
}

export function forgetTokens(sid: string) {
  for (const f of [`${sid}.jsonl`, `${sid}.turns.json`]) { try { fs.rmSync(path.join(DIR, f), { force: true }) } catch { /* none */ } }
}

// Codex's turn id for each of your messages (by its uuid), so that a rewind can fork the thread
// before one (Session.rewindCodex). In agent-usage/<session id>.turns.json.
export function readTurns(sid: string): Record<string, string> {
  return readSafe<Record<string, string>>(path.join(DIR, `${sid}.turns.json`)) ?? {}
}
export function saveTurn(sid: string, uuid: string, turn: string) {
  fs.mkdirSync(DIR, { recursive: true })
  writeSafeQuiet(path.join(DIR, `${sid}.turns.json`), JSON.stringify({ ...readTurns(sid), [uuid]: turn }))
}

// ---- plan limits --------------------------------------------------------------

type Saved = { now: Partial<Record<ProviderId, AgentLimits>>; log: Partial<Record<ProviderId, { at: number; fiveHour?: number; sevenDay?: number }[]>> }
const saved: Saved = readSafe<Saved>(LIMITS) ?? { now: {}, log: {} }
let onChange: () => void = () => {}
export function watchLimits(f: () => void) { onChange = f }

export const agentLimits = () => saved.now

export function setLimits(id: ProviderId, l: Omit<AgentLimits, 'at'>) {
  const prev = saved.now[id]
  const r4 = (x?: number) => x == null ? x : Math.round(x * 1e4) / 1e4
  const next: AgentLimits = { ...prev, ...l, fiveHour: r4(l.fiveHour ?? prev?.fiveHour), sevenDay: r4(l.sevenDay ?? prev?.sevenDay), month: r4(l.month ?? prev?.month), resets: { ...prev?.resets, ...l.resets }, at: Date.now() }
  saved.now[id] = next
  // The log keeps a report when a share moved, or once in ten minutes.
  const log = (saved.log[id] ??= []), last = log.at(-1)
  if (!last || last.fiveHour !== next.fiveHour || last.sevenDay !== next.sevenDay || next.at - last.at > 600_000) log.push({ at: next.at, fiveHour: next.fiveHour, sevenDay: next.sevenDay })
  saved.log[id] = log.filter((x) => x.at > next.at - KEEP)
  writeSafeQuiet(LIMITS, JSON.stringify(saved))
  onChange()
}

// The share of a limit the account used then: the last report at or before that time.
export function limitAt(id: ProviderId, key: 'fiveHour' | 'sevenDay', at: number): number | undefined {
  let v: number | undefined
  for (const x of saved.log[id] ?? []) { if (x.at > at) break; if (x[key] != null) v = x[key] }
  return v
}

// Codex's rate limit snapshot: a window of 300 minutes is the 5-hour limit, of 10080 the weekly one.
// A rolling update is sparse: what it leaves out stays as it was.
export function codexLimits(r: any): Omit<AgentLimits, 'at'> | null {
  if (!r) return null
  const o: Omit<AgentLimits, 'at'> = { resets: {} }
  for (const w of [r.primary, r.secondary]) {
    if (!w || typeof w.usedPercent !== 'number') continue
    const key = w.windowDurationMins != null && w.windowDurationMins <= 600 ? 'fiveHour' : 'sevenDay'
    o[key] = w.usedPercent / 100
    if (w.resetsAt) o.resets![key] = w.resetsAt * 1000
  }
  if (r.planType) o.plan = String(r.planType)
  return o.fiveHour != null || o.sevenDay != null ? o : null
}

// `agy usage` prints one line for each limit: "Gemini Models<TAB>Five Hour Limit Remaining<TAB>93%<TAB><reset>".
// The share used is what is not remaining. More than one model group: the most used counts.
export function agyLimits(out: string): Omit<AgentLimits, 'at'> | null {
  const o: Omit<AgentLimits, 'at'> = { resets: {} }
  for (const line of out.split('\n')) {
    const [, what, pct, reset] = line.split('\t')
    const m = /([\d.]+)%/.exec(pct ?? '')
    if (!what || !m) continue
    const key = /five.?hour/i.test(what) ? 'fiveHour' : /week/i.test(what) ? 'sevenDay' : null
    if (!key) continue
    const used = Math.max(0, Math.min(1, 1 - Number(m[1]) / 100))
    if (o[key] == null || used > o[key]!) {
      o[key] = used
      const t = Date.parse(reset ?? '')
      if (t > 0) o.resets![key] = t
    }
  }
  return o.fiveHour != null || o.sevenDay != null ? o : null
}

// Ask Antigravity for its limits, at most once in two minutes.
let agyAt = 0
export function pollAgy(bin: string | null) {
  if (!bin || Date.now() - agyAt < 120_000) return
  agyAt = Date.now()
  execFile(bin, ['usage'], { timeout: 20_000, windowsHide: true }, (err, out) => {
    if (err) return
    const l = agyLimits(String(out))
    if (l) setLimits('antigravity', l)
  })
}

// GitHub Copilot's monthly quota, through gh (`gh api copilot_internal/user`, the endpoint Copilot's
// own clients read): gh sends its own token to api.github.com, and Codinger never sees it. A paid plan
// counts premium requests; Copilot Free counts chat credits. At most once in two minutes.
let copilotAt = 0
export function pollCopilot() {
  if (Date.now() - copilotAt < 120_000) return
  copilotAt = Date.now()
  execFile('gh', ['api', 'copilot_internal/user'], { timeout: 20_000, windowsHide: true }, (err, out, errOut) => {
    if (err) {
      const why = /not logged|auth login|401|403/i.test(String(errOut) + err.message) ? 'gh is not signed in: run gh auth login' : (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'GitHub CLI (gh) is not installed' : `gh failed: ${String(errOut || err.message).trim().slice(0, 160)}`
      setLimits('copilot', { error: why })
      return
    }
    try {
      const d = JSON.parse(String(out)), q = d.quota_snapshots ?? {}
      const paid = q.premium_interactions?.has_quota && q.premium_interactions.entitlement > 0
      const x = paid ? q.premium_interactions : q.chat
      if (!x || x.unlimited) { setLimits('copilot', { plan: String(d.access_type_sku ?? d.copilot_plan ?? ''), error: x ? undefined : 'Copilot reported no quota' }); return }
      const reset = Date.parse(d.quota_reset_date_utc ?? d.quota_reset_date ?? '')
      setLimits('copilot', { month: Math.max(0, Math.min(1, 1 - Number(x.percent_remaining) / 100)), plan: String(d.access_type_sku ?? d.copilot_plan ?? ''), error: undefined, resets: reset > 0 ? { month: reset } : {} })
    } catch (e) { setLimits('copilot', { error: `Copilot's answer was not readable: ${(e as Error).message}` }) }
  })
}

// ---- what read_spend and save_actual tell an agent ---------------------------

// The time of a session's turns between since and until, from Codinger's own events: each
// turn runs from a message to its result. The waits between turns do not count.
export function activeFromEvents(ev: { t: string; ts: number }[], since: number, until: number): number {
  let ms = 0, open: number | null = null
  for (const e of ev) {
    if (e.t === 'user') { if (open == null) open = e.ts }
    else if (e.t === 'result' && open != null) {
      const a = Math.max(open, since), b = Math.min(e.ts, until)
      if (b > a) ms += b - a
      open = null
    }
  }
  if (open != null) { const a = Math.max(open, since), b = until; if (b > a) ms += b - a }
  return ms
}

const tok = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)
const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`

export function agentSpendText(t: ReturnType<typeof tokensSince>, o: { id: ProviderId; cli: string; plan: string; since?: number; now: number }): string {
  const l = saved.now[o.id]
  const moved = (key: 'fiveHour' | 'sevenDay', name: string) => {
    const now = l?.[key]
    if (now == null) return ''
    const then = o.since ? limitAt(o.id, key, o.since) : undefined
    return `${name} ${pct(now)}${then != null ? ` (${now - then >= 0 ? '+' : ''}${pct(now - then)} since then)` : ''}`
  }
  const limits = [moved('fiveHour', '5-hour'), moved('sevenDay', 'weekly')].filter(Boolean)
  const priced = Object.entries(t.models).filter(([, x]) => x.usd > 0).sort((a, b) => b[1].usd - a[1].usd).map(([m, x]) => `${m} $${x.usd.toFixed(2)}`)
  const unpriced = Object.entries(t.models).filter(([, x]) => !x.usd).map(([m]) => m)
  return [
    `now: ${o.now} (${new Date(o.now).toISOString()}). To measure a piece of work, call again with since set to this number.`,
    o.since ? `Since ${new Date(o.since).toISOString()}:` : 'Since Codinger began to count for this session:',
    `- ${o.id === 'codex' ? 'Model calls' : 'Turns'}: ${t.calls}`,
    `- Tokens: output ${tok(t.output)}${t.reasoning ? ` (reasoning ${tok(t.reasoning)})` : ''}, cache read ${tok(t.read)}, cache write ${tok(t.write)}, uncached input ${tok(t.input)}`,
    ...(o.id === 'codex' ? [] : ['- The tokens of a turn count when the turn ends, so this turn is not in them yet.']),
    t.usd > 0 ? `- Cost at API prices (OpenRouter's list of the makers' prices): $${t.usd.toFixed(2)} (${priced.join(', ')})${unpriced.length ? `; no price for ${unpriced.join(', ')}` : ''}. Your ${o.plan} plan pays for it.` : '',
    !t.usd ? `- Cost: Codinger has no API prices for ${unpriced.join(', ') || 'these models'}. Your ${o.plan} plan pays for it; give the cost in tokens or as a share of the plan's limits.` : '',
    limits.length ? `- ${o.cli}'s plan limits, used by the whole account (also outside Codinger): ${limits.join(', ')}` : `- ${o.cli} reports no plan limits to Codinger yet.`,
  ].join('\n')
}
