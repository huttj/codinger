// API prices of other agents' models (ChatGPT, Gemini, Copilot's models), so that Codinger can
// show their sessions' spend in dollars as it does for Claude's (shared/prices.ts). The source is
// OpenRouter's public model list (no key, no account): it lists OpenAI's and Google's models with
// their prices per token, at the prices of their makers. Codinger loads it once a day and keeps it
// in agent-prices.json, so it works offline with the last list. A model the list does not have
// stays in tokens only.
//
// The list's prices are per token; Codinger keeps them per million tokens, as shared/prices.ts does.
// Some models cost more past a long prompt (OpenRouter's "overrides"); a turn of an ACP agent adds
// up many calls, so Codinger uses the base price for all.

import path from 'node:path'
import { DATA } from './store.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import type { AgentTokens } from '../shared/types.ts'
import type { ProviderId } from '../shared/providers.ts'

const URL = 'https://openrouter.ai/api/v1/models'
const FILE = path.join(DATA, 'agent-prices.json')
const DAY = 24 * 3600_000

export type ModelPrice = { input: number; output: number; read: number; write: number }   // dollars per million tokens
type Saved = { at: number; source: string; models: Record<string, ModelPrice>; error?: string }
let saved: Saved = readSafe<Saved>(FILE) ?? { at: 0, source: URL, models: {} }

export const pricesStatus = () => ({ at: saved.at, source: saved.source, count: Object.keys(saved.models).length, ...(saved.error ? { error: saved.error } : {}) })

export async function refreshPrices(): Promise<ReturnType<typeof pricesStatus>> {
  try {
    const r = await fetch(URL, { headers: { 'user-agent': 'codinger/1.0' }, signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw new Error(`OpenRouter answered ${r.status}`)
    const list = ((await r.json()) as any)?.data ?? []
    const models: Record<string, ModelPrice> = {}
    const per = (x: unknown) => { const n = Number(x); return n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : NaN }
    for (const m of list) {
      const p = m?.pricing ?? {}, id = String(m?.id ?? '')
      if (!id || id.includes(':')) continue   // ":batch", ":free": not what an agent CLI pays
      const input = per(p.prompt), output = per(p.completion)
      if (!(input > 0) || !(output > 0)) continue
      const read = per(p.input_cache_read), write = per(p.input_cache_write)
      models[id] = { input, output, read: read >= 0 ? read : input, write: write >= 0 ? write : input }
    }
    if (!Object.keys(models).length) throw new Error('OpenRouter sent no prices')
    saved = { at: Date.now(), source: URL, models }
  } catch (e) {
    saved = { ...saved, error: (e as Error).message }
  }
  writeSafeQuiet(FILE, JSON.stringify(saved))
  return pricesStatus()
}

// Load the list now if it is older than a day, then once a day.
export function startPrices() {
  const due = () => { if (Date.now() - saved.at > DAY) void refreshPrices() }
  due()
  setInterval(due, 3600_000).unref()
}

// The names a CLI's model id can have in the list. Antigravity adds the thinking level to its ids
// (gemini-4-hydrogen-high); Copilot runs models of several makers, and names Claude's with dots.
function names(id: ProviderId, model: string): string[] {
  const base = model.replace(/-(low|medium|high|xhigh|minimal)$/, '')
  const dotted = base.replace(/^(claude-[a-z]+)-(\d+)-(\d+)$/, '$1-$2.$3')
  const makers = id === 'codex' ? ['openai'] : id === 'antigravity' || id === 'gemini' ? ['google'] : ['openai', 'google', 'anthropic', 'x-ai']
  return [...new Set(makers.flatMap((mk) => [`${mk}/${base}`, `${mk}/${dotted}`, `${mk}/${model}`]))]
}

export function agentPrice(id: ProviderId, model: string | null | undefined): ModelPrice | null {
  if (!model) return null
  for (const n of names(id, model)) if (saved.models[n]) return saved.models[n]
  return null
}

// A turn's dollars at API prices, or null when the list has no price for the model.
export function agentCost(id: ProviderId, model: string | null | undefined, t: AgentTokens): number | null {
  const p = agentPrice(id, model)
  if (!p) return null
  return (p.input * t.input + p.read * t.read + p.write * t.write + p.output * t.output) / 1e6
}
