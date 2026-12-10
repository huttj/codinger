// A session's prompt cache as the page shows it (shared/cache.ts): how long it
// stays warm, and whether a send now would write a big context to it again.

import { useEffect, useState } from 'react'
import type { SessionMeta } from '../../shared/types.ts'
import { DEFAULT_CACHE_GUARD, cacheLeft, knownTtl } from '../../shared/cache.ts'
import { changed, state } from './store.ts'
import { WEEK, coldCost, freshCost, recentSpend, warmCost } from '../../shared/prices.ts'
import { PROVIDER_NAMES } from '../../shared/providers.ts'
import { kTokens } from './util.ts'
import { effectiveRate, peekCosts } from './components/CostPanel.tsx'

export function useNow(every = 15_000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t) }, [every])
  return now
}

export function cacheOf(m: SessionMeta, now: number) {
  const ttl = m.cache?.ttl ?? knownTtl(state.sessions)
  const left = cacheLeft(m, now, ttl)
  const guard = state.settings.cacheGuard ?? DEFAULT_CACHE_GUARD
  const cold = left != null && left <= 0
  // A send now would re-cache more than you allowed without asking.
  const blocked = cold && !!guard && m.context.used >= guard
  // Writing to the cache costs 1.25× input (5 minutes) or 2× (1 hour); reading it, a
  // fraction of input that depends on the model (shared/prices.ts).
  const model = m.model?.includes('-') ? m.model : m.expectedModel ?? m.model
  const dollars = { cold: coldCost(m.context.used, model, ttl), warm: warmCost(m.context.used, model), fresh: freshCost(m.context.used, model) }
  const times = Math.round(dollars.cold / (dollars.warm || 1e-9))
  // The same in your 5-hour limit, once the meter (server/meter.ts) has an estimate.
  const r = state.usage.rate?.fiveHour
  const share = (dollars: number) => r == null ? null : dollars * r * 100
  const limit = {
    cold: share(dollars.cold),
    warm: share(dollars.warm),
    left: state.usage.fiveHour == null ? null : Math.max(0, 100 - state.usage.fiveHour * 100),
  }
  // Chat on here, or start a new session from the notes: after how many messages the new one costs less.
  const fresh = newChat(m, model, ttl)
  const here = cold ? dollars.cold : dollars.warm
  const after = fresh.first <= here ? 1 : dollars.warm > fresh.next ? 1 + Math.ceil((fresh.first - here) / (dollars.warm - fresh.next)) : null
  return { ttl, left, cold, blocked, times, limit, dollars, fresh: { ...fresh, after } }
}

// A new session from this one's notes: its first message writes Claude Code's system
// prompt and tools (less what other sessions have cached already) and the notes to the
// cache; each later message reads that much. Sizes from the sessions seen so far.
// The median base of all sessions. Each row of the sidebar asks for it at each render, and a sort
// of 500 sessions for each row took most of a render, so it is kept for 2 seconds.
let median: { of: SessionMeta[]; at: number; base: { total: number; read: number } } | null = null
function medianBase() {
  const now = Date.now()
  if (median && median.of === state.sessions && now - median.at < 2000) return median.base
  const bases = state.sessions.flatMap((s) => s.base ? [s.base] : []).sort((a, b) => a.total - b.total)
  median = { of: state.sessions, at: now, base: bases[Math.floor(bases.length / 2)] ?? { total: 32_000, read: 16_000 } }
  return median.base
}
function newChat(m: SessionMeta, model: string | null | undefined, ttl: number) {
  const base = medianBase()
  const tokens = base.total + (m.notes?.size ?? 0)
  return { tokens, first: warmCost(base.read, model) + coldCost(tokens - base.read, model, ttl), next: warmCost(tokens, model) }
}

// A cost as a share of sending the same tokens with no cache: "8% of a fresh send".
export const ofFresh = (dollars: number, fresh: number) => {
  const x = dollars / (fresh || 1e-9)
  return x >= 1.5 ? `${+x.toFixed(1)}× a fresh send` : `${pct(x * 100)} of a fresh send`
}

// Your effective rate (CostPanel.tsx): null until Codinger has read your costs, or without a price.
export const effRate = () => effectiveRate(peekCosts())

export const usd = (x: number) => x < 0.01 ? '<$0.01' : x < 100 ? `$${x.toFixed(2)}` : `$${Math.round(x)}`

// A cost as you chose to see it (Settings > Costs, state.money):
// - usd: dollars at API prices;
// - eff: what it cost you: the dollars at API prices times your effective rate (CostPanel.tsx:
//   effectiveRate, your plan's price over the API work of the last 7 days); dollars at API
//   prices until Codinger knows the rate;
// - tokens: the tokens of the calls (SessionMeta.tokens: new input, cache reads, cache writes and
//   output); where only a cost in dollars is known (a cache rewrite), dollars at API prices;
// - pct, week: a share of your 5-hour or weekly limit, once the meter (server/meter.ts) has an
//   estimate for that limit.
export type MoneyMode = 'usd' | 'eff' | 'tokens' | 'pct' | 'week'
export const isShare = (mode = state.money) => mode === 'pct' || mode === 'week'
const LIMITS = { pct: { key: 'fiveHour', name: '5-hour limit', short: '5h' }, week: { key: 'sevenDay', name: 'weekly limit', short: '7d' } } as const
export const limitOf = (mode = state.money) => LIMITS[mode === 'week' ? 'week' : 'pct']
export function shareOf(dollars: number, mode = state.money): number | null {
  if (!isShare(mode)) return null
  const r = state.usage.rate?.[limitOf(mode).key]
  return r == null ? null : dollars * r * 100
}
// What is left of that limit, in percent.
export function limitLeft(mode = state.money): number | null {
  const u = state.usage[limitOf(mode).key]
  return u == null ? null : Math.max(0, 100 - u * 100)
}

// The choice a cost in dollars shows in: tokens, and the effective rate before Codinger knows it, show API dollars.
export const dollarMode = (mode = state.money): MoneyMode => mode === 'tokens' || (mode === 'eff' && effRate() == null) ? 'usd' : mode

// "$0.12" or "0.4%": the number alone, with no words after it. Without an estimate of the
// limit yet, a share shows as "…%".
export function money(dollars: number, mode = state.money): string {
  const m = dollarMode(mode)
  if (m === 'eff') return usd(dollars * effRate()!)
  if (m === 'usd') return usd(dollars)
  const s = shareOf(dollars, m)
  return s == null ? '…%' : pct(s)
}

// The same in a sentence: "0.7% of your 5-hour limit", "$0.40 at your effective rate", or "$1.60 at API prices".
export function moneyLong(dollars: number, mode = state.money): string {
  const r = effRate()
  if (mode === 'eff' && r != null) return `${usd(dollars * r)} at your effective rate`
  const s = shareOf(dollars, mode)
  return s == null ? `${usd(dollars)} at API prices` : `${pct(s)} of your ${limitOf(mode).name}`
}

// What a conversation has cost so far, as a label (the number alone) and a tooltip.
// Percent: its share of your 5-hour limit over the last 5 hours, and of your weekly limit
// over the last 7 days; dollars and tokens: everything since Codinger began to count.
export function spendOf(m: SessionMeta) {
  if (m.provider) return tokensOf(m)
  if (!m.spend?.usd) return null
  const r = state.usage.rate
  const recent = recentSpend(m, 5 * 3_600_000), week = recentSpend(m, WEEK)
  const share = r?.fiveHour == null ? null : recent * r.fiveHour * 100
  const weekShare = r?.sevenDay == null ? null : week * r.sevenDay * 100
  const rate = effRate(), t = m.tokens, all = t ? t.input + t.read + t.write + t.output : 0
  const mode: MoneyMode = state.money === 'tokens' ? (all ? 'tokens' : 'usd') : dollarMode()
  const label = mode === 'eff' ? usd(m.spend.usd * rate!)
    : mode === 'tokens' ? kTokens(all)
    : mode === 'week' ? (weekShare == null ? '…%' : pct(weekShare))
    : mode === 'pct' ? (share == null ? '…%' : pct(share))
    : usd(m.spend.usd)
  const keep = m.spend.keep ? ` Notes and keep-warm calls: ${usd(m.spend.keep)}.` : ''
  const tip = `This session cost ${usd(m.spend.usd)} at API prices since ${new Date(m.spend.since).toLocaleDateString()}, each call at the price of that time.${keep}`
    + (rate != null ? ` At your effective rate of the last 7 days, that cost you ${usd(m.spend.usd * rate)}.` : '')
    + (t && all ? `\n\nTokens since ${new Date(t.since).toLocaleDateString()}: ${kTokens(all)}. ${kTokens(t.read)} read from the cache, ${kTokens(t.write)} written to it, ${kTokens(t.input)} other input, ${kTokens(t.output)} output.` : '')
    + `\n\nLast 5 hours: ${usd(recent)}${share != null ? `, about ${pct(share)} of your 5-hour limit` : '. Codinger does not know the 5-hour limit in dollars yet'}.`
    + `\n\nLast 7 days: ${usd(week)}${weekShare != null ? `, about ${pct(weekShare)} of your weekly limit` : '. Codinger does not know the weekly limit in dollars yet'}.`
  return { label, tip }
}

// What some sessions cost together, as a label in the chosen form (state.money). Dollars and
// tokens count every session; your effective rate and the shares of the limits count only
// Claude sessions, as only those use your Claude plan. null: none of them cost anything yet.
export function spendOfAll(ms: SessionMeta[]): string | null {
  const tok = (m: SessionMeta) => m.tokens ? m.tokens.input + m.tokens.read + m.tokens.write + m.tokens.output : 0
  const sum = (f: (m: SessionMeta) => number, list = ms) => list.reduce((a, m) => a + f(m), 0)
  const claude = ms.filter((m) => !m.provider)
  const all = sum((m) => m.spend?.usd ?? 0), tokens = sum(tok)
  if (!all && !tokens) return null
  if (state.money === 'tokens' && tokens) return kTokens(tokens)
  const mode = dollarMode()
  if (mode === 'usd') return usd(all)
  if (mode === 'eff') return usd(sum((m) => m.spend?.usd ?? 0, claude) * effRate()!)
  const r = state.usage.rate?.[limitOf(mode).key]
  const spent = sum((m) => recentSpend(m, mode === 'pct' ? 5 * 3_600_000 : WEEK), claude)
  return r == null ? '…%' : pct(spent * r * 100)
}

// A session on another agent CLI: its tokens, as its CLI reported them (server/agentusage.ts).
// Codinger has no prices for those models, so no dollars; its plan limits count the whole account.
function tokensOf(m: SessionMeta) {
  const t = m.tokens, p = m.provider!
  if (!t) return null
  const all = t.input + t.read + t.write + t.output
  if (!all) return null
  const name = PROVIDER_NAMES[p].name, l = state.usage.agents?.[p]
  const limits = [l?.fiveHour != null ? `5-hour ${pct(l.fiveHour * 100)}` : '', l?.sevenDay != null ? `weekly ${pct(l.sevenDay * 100)}` : ''].filter(Boolean)
  const usdNow = m.spend?.usd ?? 0
  const tip = `This session used ${kTokens(all)} tokens since ${new Date(t.since).toLocaleDateString()}: ${kTokens(t.input)} new input, ${kTokens(t.read)} input from the cache, ${kTokens(t.output)} output${t.reasoning ? ` (${kTokens(t.reasoning)} of it reasoning)` : ''}.`
    + (usdNow ? `\n\nAt API prices (OpenRouter's list of the makers' prices) that is ${usd(usdNow)}. Your ${name} plan pays for it.` : `\n\nCodinger has no API price for this model, so it shows no dollars. Your ${name} plan pays for it.`)
    + (limits.length ? `\n\nYour ${name} plan's limits, used by the whole account: ${limits.join(', ')}.` : '')
  return { label: usdNow ? usd(usdNow) : kTokens(all), tip }
}

// A click on a cost shows the next choice that can show now.
const ORDER: MoneyMode[] = ['usd', 'eff', 'tokens', 'pct', 'week']
export function toggleMoney() {
  const ok = ORDER.filter((x) => !(x === 'pct' && state.usage.noFiveHour) && !(x === 'eff' && effRate() == null))
  state.money = ok[(ok.indexOf(state.money) + 1) % ok.length]
  localStorage.setItem('codinger.money', JSON.stringify(state.money))
  changed()
}

export const pct = (x: number) => x < 0.1 ? '<0.1%' : x < 10 ? `${x.toFixed(1)}%` : `${Math.round(x)}%`

export const minutes = (ms: number) => ms < 60_000 ? '<1m' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.floor(ms / 60_000) % 60}m`
