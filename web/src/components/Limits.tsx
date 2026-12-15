// The sidebar footer's plan limits, and the menu a click on them opens: what the footer shows
// (a share of the limits, API dollars, plan dollars or tokens, over a span of time, for all plans
// together or each plan), which agents it counts, and each agent's limits in full. The choices
// are kept in the browser (codinger.limitsShow, codinger.limitsHidden).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogos.tsx'
import { CheckIcon } from './Icons.tsx'
import { useCosts } from './CostPanel.tsx'
import { changed, state, useStore } from '../store.ts'
import { rollUp, suggestedPrice } from '../../../shared/agentplans.ts'
import { dayKey, money, type CostsReply } from '../../../shared/costs.ts'
import { kTokens } from '../util.ts'
import { PROVIDER_NAMES, type ProviderId } from '../../../shared/providers.ts'
import type { AgentLimits, Settings, Usage } from '../../../shared/types.ts'

// A limit close to used up: yellow from 80%, red from 90%.
const level = (used: number) => used >= 0.9 ? 'usage-bad' : used >= 0.8 ? 'usage-warn' : ''
const pct = (x: number) => `${Math.round(x * 100)}%`

// Each plan's limits, Claude's first, as each CLI reports them: the shares used (0–1) of its 5-hour,
// weekly or monthly (Copilot) window, and what you pay for it a month (Settings › Plan and cost;
// for another agent, the list price of its plan until you confirm one). Reports older than 8 days
// are left out.
type Plan = { id: ProviderId; five?: number; week?: number; month?: number; resets?: { fiveHour?: number; sevenDay?: number; month?: number }; plan?: string; usd: number | null; suggested?: boolean }
function plansOf(u: Usage, settings: Settings, claudeList: number | null): Plan[] {
  const out: Plan[] = []
  // Claude's: the price you saved, else the list price of the plan Claude Code is signed in to.
  // Its resetsAt (seconds) is the 5-hour window's.
  if (u.fiveHour != null || u.sevenDay != null) out.push({ id: 'claude', five: u.fiveHour, week: u.sevenDay, resets: u.resetsAt ? { fiveHour: u.resetsAt * 1000 } : undefined, plan: settings.plan?.tier, usd: settings.plan?.usd ?? claudeList, suggested: !settings.plan && claudeList != null })
  for (const [id, l] of Object.entries(u.agents ?? {}) as [ProviderId, AgentLimits | undefined][]) {
    if (!l || Date.now() - l.at > 8 * 86_400_000 || (l.fiveHour == null && l.sevenDay == null && l.month == null)) continue
    const mine = settings.agentPlans?.[id], list = suggestedPrice(id, l.plan)
    out.push({ id, five: l.fiveHour, week: l.sevenDay, month: l.month, resets: l.resets, plan: l.plan, usd: mine?.usd ?? list, suggested: !mine && list != null })
  }
  return out
}
// A plan's share in the roll-up: its weekly window, else its monthly one (Copilot), else its 5-hour one.
const shareOf = (p: Plan) => p.week ?? p.month ?? p.five ?? 0

// What the footer shows: a kind of number over a span of time, for all plans together or for
// each plan (each). Kinds: the share used of each plan's limit (pct); Claude's API work at API
// prices (usd); what you pay, in the share of your limits you used (plan: a plan's share of its
// window times what that window costs you, a week of the monthly price or the month for a monthly
// quota; for a day, a month or all time, Claude's API dollars as a share of its weekly limit times
// what a week costs); the tokens of Claude's calls on all your machines (the usage ledger,
// server/usage.ts: new input, cache writes, cache reads and output). Spans: Claude's 5-hour
// window; today; Claude's weekly window (the last 7 days until Codinger knows when it started);
// this month; all time. The other CLIs report no dollars and no tokens by day, only shares.
type Kind = 'pct' | 'usd' | 'plan' | 'tokens'
type Span = 'five' | 'day' | 'week' | 'month' | 'all'
type Show = { kind: Kind; span: Span; each: boolean }
const KINDS: [Kind, string][] = [['pct', 'Percent'], ['usd', 'API cost'], ['plan', 'Plan cost'], ['tokens', 'Tokens']]
const SPANS: [Span, string][] = [['five', '5 hours'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['all', 'All time']]
// The span's short name in the footer.
const spanTag = (s: Span) => s === 'five' ? '5h' : s === 'day' ? 'Today' : s === 'week' ? '7d' : s === 'month' ? new Date().toLocaleString([], { month: 'short' }) : 'All time'
const TOTAL: Show = { kind: 'pct', span: 'week', each: false }
// How costs show for each choice (state.money): a share of the 5-hour or weekly limit, API dollars,
// dollars at your effective rate (what the plan dollars are), or tokens.
const moneyOf = (s: Show): typeof state.money => s.kind === 'pct' ? (s.span === 'five' ? 'pct' : 'week') : s.kind === 'usd' ? 'usd' : s.kind === 'plan' ? 'eff' : 'tokens'
// The choice kept in the browser; before it, one of seven views (codinger.limitsView).
const OLD: Record<string, Show> = {
  together: TOTAL, week: { kind: 'pct', span: 'week', each: true }, five: { kind: 'pct', span: 'five', each: true },
  'usd-week': { kind: 'usd', span: 'week', each: false }, 'usd-five': { kind: 'usd', span: 'five', each: false },
  'plan-week': { kind: 'plan', span: 'week', each: false }, 'tokens-week': { kind: 'tokens', span: 'week', each: false },
}
function readShow(): Show {
  try {
    const s = JSON.parse(localStorage.getItem('codinger.limitsShow') ?? 'null')
    if (KINDS.some(([k]) => k === s?.kind) && SPANS.some(([x]) => x === s?.span)) return { kind: s.kind, span: s.span, each: !!s.each }
  } catch {}
  return OLD[localStorage.getItem('codinger.limitsView') ?? ''] ?? TOTAL
}
// Whether a number shows with its capacity (used / whole), when it has one.
const readCapacity = () => localStorage.getItem('codinger.limitsCapacity') !== 'false'
const readHidden = (): ProviderId[] => { try { return JSON.parse(localStorage.getItem('codinger.limitsHidden') ?? '[]') } catch { return [] } }

// Claude's API dollars in a window, and the whole window in dollars, when the meter knows its rate.
function dollars(u: Usage, key: 'fiveHour' | 'sevenDay'): { used: number; whole: number } | null {
  const share = u[key], rate = u.rate?.[key]
  return share != null && rate ? { used: share / rate, whole: 1 / rate } : null
}

// What a plan's current window costs you, and the part of it you used: the weekly window is a week
// of the monthly price (12 / 52), a monthly quota the whole price. null: no price, or only a 5-hour share.
function planDollars(p: Plan): { used: number; whole: number; month: boolean } | null {
  if (p.usd == null) return null
  if (p.week != null) { const whole = p.usd * 12 / 52; return { used: p.week * whole, whole, month: false } }
  if (p.month != null) return { used: p.month * p.usd, whole: p.usd, month: true }
  return null
}
// The same for all priced plans you show, added up.
function plansDollars(plans: Plan[]): { used: number; whole: number } | null {
  const each = plans.map(planDollars).filter((x) => x != null && x.whole > 0) as { used: number; whole: number }[]
  return each.length ? { used: each.reduce((a, x) => a + x.used, 0), whole: each.reduce((a, x) => a + x.whole, 0) } : null
}

const DAY = 86_400_000
// What a share of the weekly limit is in the share of a day or a month of it: a day is 7/365 of a
// year's limits (52 weeks), a month 1/12.
const perSpan = (span: Span) => span === 'day' ? 52 / 365 : 52 / 12
// How many weeks of limits a span holds: a day's or a month's part of a week, and for all time the
// weeks since the first day Codinger has. null: not known (no first day).
function weeksIn(span: Span, c: CostsReply): number | null {
  if (span === 'week') return 1
  if (span === 'day' || span === 'month') return perSpan(span)
  if (span === 'all' && c.since) { const [y, m, d] = c.since.split('-').map(Number); return Math.max(1, (Date.now() - new Date(y, m - 1, d).getTime()) / DAY) / 7 }
  return null
}
// Claude's current weekly window, from claude.ai's last report: rolled on by whole weeks when a
// reset passed since then. null: Codinger does not know it yet.
function planWeek(c: CostsReply | null): { start: number; end: number } | null {
  if (!c?.week) return null
  let end = c.week.resets
  while (end <= Date.now()) end += 7 * DAY
  return { start: end - 7 * DAY, end }
}
// When a span starts (ms); null: all time.
function spanStart(s: Span, c: CostsReply | null): number | null {
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0)
  if (s === 'day' || s === 'five') return midnight.getTime()
  if (s === 'week') return planWeek(c)?.start ?? midnight.getTime() - 6 * DAY
  if (s === 'month') { midnight.setDate(1); return midnight.getTime() }
  return null
}
// A record by day (tokens or API dollars) added up from a time on. The ledger keeps tokens by day
// only, so the first day counts in the share of that day's API dollars spent from that hour on.
function sumSince(rec: Record<string, number>, from: number | null, c: CostsReply): number {
  let n = 0
  const first = from == null ? '' : dayKey(from), h = from == null ? 0 : new Date(from).getHours()
  for (const [k, x] of Object.entries(rec)) {
    if (!x || k < first) continue
    if (k > first || h === 0) { n += x; continue }
    const hrs = c.days[k]?.hours, all = hrs?.reduce((a, y) => a + y, 0)
    n += x * (all ? hrs!.slice(h).reduce((a, y) => a + y, 0) / all : (24 - h) / 24)
  }
  return n
}
const usdByDay = (c: CostsReply) => Object.fromEntries(Object.entries(c.days).map(([k, d]) => [k, d.usd]))

// The numbers for a choice: one row for all plans together (id null), or one for each plan.
// used: a share (0-1), dollars or tokens; whole: the limit or price of the span, when there is one.
// No rows: no data for the plans you show.
type Row = { id: ProviderId | null; used: number; whole?: number }
function measure(s: Show, plans: Plan[], u: Usage, c: CostsReply | null): Row[] {
  const claude = plans.find((p) => p.id === 'claude')
  const one = (id: ProviderId, used: number, whole?: number): Row[] => [{ id: s.each ? id : null, used, whole }]
  if (s.kind === 'pct') {
    if (s.span === 'all') return []
    if (s.span === 'day' || s.span === 'month') {
      // Claude's API dollars in the span as a share of its weekly limit, as the share of a day's or
      // a month's part of it; a monthly quota (Copilot's) as it is, in the month.
      const rate = u.rate?.sevenDay ?? c?.rate?.sevenDay
      const each: { p: Plan; x: number }[] = []
      if (claude && rate && c) each.push({ p: claude, x: sumSince(usdByDay(c), spanStart(s.span, c), c) * rate / perSpan(s.span) })
      if (s.span === 'month') for (const p of plans) if (p.month != null && p.week == null) each.push({ p, x: p.month })
      if (!each.length) return []
      if (s.each) return each.map(({ p, x }) => ({ id: p.id, used: x, whole: 1 }))
      const r = rollUp(each.map(({ p, x }) => ({ id: p.id, share: x, usd: p.usd })))
      return r ? [{ id: null, used: r.share, whole: 1 }] : []
    }
    const each = plans.map((p) => ({ p, x: s.span === 'five' ? p.five : p.week ?? p.month })).filter((e) => e.x != null)
    if (!each.length) return []
    if (s.each) return each.map(({ p, x }) => ({ id: p.id, used: x!, whole: 1 }))
    // All plans together: each plan counts by what you pay for it a month.
    const r = rollUp(s.span === 'five' ? each.map(({ p, x }) => ({ id: p.id, share: x!, usd: p.usd })) : plans.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd })))
    return r ? [{ id: null, used: r.share, whole: 1 }] : []
  }
  if (s.kind === 'usd') {
    if (!claude) return []
    if (s.span === 'five') { const d = dollars(u, 'fiveHour'); return d ? one('claude', d.used, d.whole) : [] }
    if (!c) return []
    // The capacity: the span's weeks of the weekly limit in dollars.
    const rate = u.rate?.sevenDay ?? c.rate?.sevenDay, weeks = weeksIn(s.span, c)
    return one('claude', sumSince(usdByDay(c), spanStart(s.span, c), c), rate && weeks ? weeks / rate : undefined)
  }
  if (s.kind === 'tokens') {
    if (!claude || !c?.tokens || s.span === 'five') return []
    // The capacity in tokens: the dollar capacity at the span's tokens per dollar.
    const used = sumSince(c.tokens, spanStart(s.span, c), c), usd = sumSince(usdByDay(c), spanStart(s.span, c), c)
    const rate = u.rate?.sevenDay ?? c.rate?.sevenDay, weeks = weeksIn(s.span, c)
    return one('claude', used, rate && weeks && usd > 0 ? used * weeks / rate / usd : undefined)
  }
  // Plan dollars.
  if (s.span === 'five') return []
  if (s.span === 'week') {
    if (s.each) return plans.map((p) => ({ p, d: planDollars(p) })).filter((x) => x.d && x.d.whole > 0).map(({ p, d }) => ({ id: p.id, used: d!.used, whole: d!.whole }))
    const d = plansDollars(plans)
    return d ? [{ id: null, used: d.used, whole: d.whole }] : []
  }
  const rows: Row[] = []
  // Claude's: its API dollars as a share of the weekly limit, times what a week of the plan costs.
  const rate = u.rate?.sevenDay ?? c?.rate?.sevenDay
  if (claude?.usd && rate && c) rows.push({ id: 'claude', used: sumSince(usdByDay(c), spanStart(s.span, c), c) * rate * claude.usd * 12 / 52, whole: weeksIn(s.span, c) != null ? weeksIn(s.span, c)! * claude.usd * 12 / 52 : undefined })
  // A monthly quota (Copilot's) counts in this month.
  if (s.span === 'month') for (const p of plans) { const d = p.month != null && p.week == null ? planDollars(p) : null; if (d) rows.push({ id: p.id, used: d.used, whole: d.whole }) }
  if (s.each || rows.length < 2) return s.each ? rows : rows.map((r) => ({ ...r, id: null }))
  return [{ id: null, used: rows.reduce((a, r) => a + r.used, 0), whole: rows.every((r) => r.whole != null) ? rows.reduce((a, r) => a + r.whole!, 0) : undefined }]
}
const tokensText = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : kTokens(n)
// A row's number: in full (with its limit or price), or short (in the menu's span buttons).
// cap: with its capacity, when it has one (Show capacity in the menu).
function valueText(k: Kind, r: Row, short = false, cap = true): string {
  if (k === 'pct') return pct(r.used)
  const f = k === 'tokens' ? tokensText : money
  return r.whole != null && !short && cap ? `${f(r.used)} / ${f(r.whole)}` : f(r.used)
}
// A choice with no data for the plans you show falls back to all plans together; a kind keeps its
// span when it has data for it, else takes the week, else its first span with data.
function usable(s: Show, ok: (s: Show) => boolean): Show {
  if (ok(s)) return s
  const span = (['week', ...SPANS.map(([x]) => x)] as Span[]).find((x) => ok({ ...s, span: x }))
  return span ? { ...s, span } : s
}

export function LimitsRollUp({ u, openSettings }: { u: Usage; openSettings(): void }) {
  const st = useStore()
  const c = useCosts()
  const [show, setShow] = useState(readShow)
  const [hidden, setHidden] = useState(readHidden)
  const [cap, setCap] = useState(readCapacity)
  const flipCap = () => { setCap(!cap); localStorage.setItem('codinger.limitsCapacity', String(!cap)) }
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const all = plansOf(u, st.settings, c?.plan?.usd ?? null)
  const plans = all.filter((p) => !hidden.includes(p.id))
  const ok = (s: Show) => measure(s, plans, u, c).length > 0
  const shows = ok(show) ? show : TOTAL
  const pick = (want: Show) => {
    const s = usable(want, ok)
    setShow(s); localStorage.setItem('codinger.limitsShow', JSON.stringify(s))
    // The footer's choice is how costs show everywhere too (sessions, artifacts; web/src/cache.ts).
    const m = moneyOf(s)
    state.money = m === 'pct' && u.noFiveHour ? 'week' : m
    localStorage.setItem('codinger.money', JSON.stringify(state.money)); changed()
  }
  // The footer's choice and how costs show (state.money) are one choice. On load, the footer's sets
  // it. When something else sets it (the cost settings, a click on a cost), the footer follows.
  const loaded = useRef(false)
  useEffect(() => {
    if (!all.length) return
    const m = state.money, want = moneyOf(shows)
    const first = !loaded.current
    loaded.current = true
    if (want === m || (want === 'pct' && m === 'week' && u.noFiveHour)) return
    if (first) pick(shows)
    else pick(m === 'pct' ? { ...shows, kind: 'pct', span: 'five' } : m === 'week' ? { ...shows, kind: 'pct', span: shows.span === 'five' ? 'week' : shows.span }
      : { ...shows, kind: m === 'usd' ? 'usd' : m === 'eff' ? 'plan' : 'tokens' })
  }, [st.money, shows.kind, shows.span, all.length])
  if (!all.length) return null
  const toggle = (id: ProviderId) => {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
    setHidden(next); localStorage.setItem('codinger.limitsHidden', JSON.stringify(next))
  }
  return (
    <>
      <div className="usage" data-pid="limits-rollup" ref={anchor} onClick={() => setOpen(!open)}>
        <Face u={u} plans={plans} show={shows} c={c} cap={cap && !(shows.each && plans.length > 1)} />
      </div>
      {open && <LimitsMenu at={anchor.current} u={u} c={c} all={all} hidden={hidden} show={shows} cap={cap} flipCap={flipCap} pick={pick} toggle={toggle} openSettings={() => { setOpen(false); openSettings() }} onClose={() => setOpen(false)} />}
    </>
  )
}

// What the footer shows for the choice: one number, or one for each agent with its logo.
function Face({ u, plans, show, c, cap }: { u: Usage; plans: Plan[]; show: Show; c: CostsReply | null; cap: boolean }) {
  if (!plans.length) return <span>Limits</span>
  const many = plans.length > 1
  // A 5-hour share close to its limit shows next to the other choices.
  const hot = show.kind === 'pct' && show.span === 'five' ? undefined : plans.filter((p) => (p.five ?? 0) >= 0.8).sort((a, b) => b.five! - a.five!)[0]
  const hotPart = hot && <><span className="usage-dot">·</span><span>5h</span>{many && <span className="usage-logos"><AgentLogo id={hot.id} size={10} /></span>}<span className={level(hot.five!)}>{pct(hot.five!)}</span></>
  const rows = measure(show, plans, u, c)
  if (show.kind === 'pct' && show.span === 'week' && !show.each) {
    const r = rollUp(plans.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd })))!
    // The logos of the plans in the number: a plan with no price is not in it while another has one.
    const counted = r.weighted ? plans.filter((p) => p.usd != null && p.usd > 0) : plans
    // [span] [logos] [share]: no dot inside a group, a dot between the week and the 5-hour group.
    return <>
      <span>{spanTag(show.span)}</span>
      {counted.length > 1 && <span className="usage-logos">{counted.map((p) => <AgentLogo key={p.id} id={p.id} size={10} />)}</span>}
      <span className={level(Math.max(...counted.map(shareOf)))}>{pct(r.share)}</span>
      {hotPart}
    </>
  }
  return <>
    <span>{spanTag(show.span)}</span><span className="usage-dot">·</span>
    {rows.length ? rows.map((r) => <span key={r.id ?? 'all'} className={`usage-each ${r.whole ? level(r.used / r.whole) : ''}`}>{many && r.id && <AgentLogo id={r.id} size={10} />}{valueText(show.kind, r, false, cap)}</span>) : <span>–</span>}
    {hotPart}
  </>
}

function LimitsMenu({ at, u, c, all, hidden, show, cap, flipCap, pick, toggle, openSettings, onClose }: {
  at: HTMLElement | null; u: Usage; c: CostsReply | null; all: Plan[]; hidden: ProviderId[]; show: Show
  cap: boolean; flipCap(): void; pick(s: Show): void; toggle(id: ProviderId): void; openSettings(): void; onClose(): void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !at?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', onClose)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); window.removeEventListener('resize', onClose) }
  }, [at, onClose])
  // Above the footer, centered on it, inside the window. On whole pixels, from the top: at a
  // fractional position the 1px lines of the segment bars blur or drop out at a scale of 1. After
  // each render, as a change of choice changes the menu's height.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const a = at?.getBoundingClientRect(), r = box.current?.getBoundingClientRect()
    if (!a || !r) return
    const left = Math.round(Math.max(6, Math.min(a.left + a.width / 2 - r.width / 2, innerWidth - r.width - 6))), top = Math.max(6, Math.round(a.top - 6 - r.height))
    if (pos?.left !== left || pos?.top !== top) setPos({ left, top })
  })
  const shown = all.filter((p) => !hidden.includes(p.id))
  const rows = (s: Show) => measure(s, shown, u, c)
  // Each subscription's own number, which leaves no room for its capacity.
  const each = show.each && shown.length > 1
  const r = shown.length ? rollUp(shown.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd }))) : null
  const unpriced = shown.filter((p) => p.usd == null).map((p) => PROVIDER_NAMES[p.id].name)
  const five = dollars(u, 'fiveHour')
  const pw = planWeek(c)
  // Each span's number for the kind, all plans together, short.
  const spanValue = (span: Span) => { const x = rows({ ...show, span, each: false }); return x.length ? valueText(show.kind, x[0], true) : '' }
  const when = (t?: number) => t ? new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  const date = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  // A plan's shares, when each resets, and its price.
  const lines = (p: Plan) => {
    return [
      p.five != null ? `5-hour ${pct(p.five)}${p.resets?.fiveHour ? ` · resets ${when(p.resets.fiveHour)}` : ''}` : '',
      p.week != null ? `Weekly ${pct(p.week)}${(p.id === 'claude' ? pw?.end : p.resets?.sevenDay) ? ` · resets ${when(p.id === 'claude' ? pw?.end : p.resets?.sevenDay)}` : ''}` : '',
      p.month != null ? `Monthly ${pct(p.month)}${p.resets?.month ? ` · resets ${when(p.resets.month)}` : ''}` : '',
      p.usd == null ? 'No price yet, so not in the total' : `${money(p.usd)} a month${p.suggested ? ' (list price, not confirmed)' : ''}`,
    ].filter(Boolean)
  }
  return (
    <div className="menu ctx-menu limits-menu" ref={box} data-pid="limits-menu" style={pos ?? { left: -9999, top: 0 }}>
      <div className="ctx-head">Show</div>
      <div className="lm-segs">
        <div className="seg lm-seg" data-pid="limits-kind">
          {KINDS.map(([k, label]) => {
            const can = SPANS.some(([x]) => rows({ ...show, kind: k, span: x }).length)
            return <button key={k} className={show.kind === k ? 'on' : ''} disabled={!can} onClick={() => pick({ ...show, kind: k })}>{label}</button>
          })}
        </div>
        <div className="seg lm-seg" data-pid="limits-span">
          {/* The 5-hour span shows only when a plan has a 5-hour limit. */}
          {SPANS.filter(([x]) => x !== 'five' || shown.some((p) => p.five != null)).map(([x, label]) => {
            const v = spanValue(x)
            return <button key={x} className={show.span === x ? 'on' : ''} disabled={!v} onClick={() => pick({ ...show, span: x })}>
              <span>{label}</span><span className="lm-seg-val">{v || '–'}</span>
            </button>
          })}
        </div>
      </div>
      <button className="lm-item" data-pid="limits-each" disabled={shown.length < 2} onClick={() => pick({ ...show, each: !show.each })}>
        <span className="lm-check">{show.each && <CheckIcon size={13} />}</span>
        <span>Each subscription separately</span>
      </button>
      {/* The footer has no room for each subscription's number with its capacity. */}
      <button className="lm-item" data-pid="limits-capacity" disabled={show.kind === 'pct' || each} onClick={flipCap}>
        <span className="lm-check">{cap && !each && <CheckIcon size={13} />}</span>
        <span>Show capacity</span>
      </button>
      {show.kind === 'pct' && show.span === 'week' && !show.each && r && <div className="lm-note">
        {r.weighted ? 'Each plan counts by what you pay for it a month.' : 'No plan has a price yet, so this is the most used plan.'}
        {r.weighted && unpriced.length ? ` Not in the number: ${unpriced.join(', ')} (no price).` : ''}
      </div>}
      {show.kind === 'plan' && <div className="lm-note">{show.span === 'week'
        ? 'The share of each plan\'s window you used, times what that window costs you: a week is 12/52 of the monthly price.'
        : 'Claude\'s API dollars as a share of its weekly limit, times what a week of the plan costs you.'}{unpriced.length ? ` Not in it: ${unpriced.join(', ')} (no price).` : ''}</div>}
      {show.kind === 'pct' && (show.span === 'day' || show.span === 'month') && <div className="lm-note">{show.span === 'day'
        ? 'Claude\'s use today as a share of a day\'s part of its weekly limit (a seventh of it). Over 100% means faster than the week allows.'
        : 'Claude\'s use this month as a share of a month\'s part of its weekly limit (about 4.3 weeks).'}</div>}
      {show.kind === 'usd' && <div className="lm-note">{show.span !== 'five' || five ? 'Claude only, at API prices. The other agents report no dollars.' : 'Codinger does not know your Claude limits in dollars yet. It learns them as you use Claude Code.'}</div>}
      {cap && !each && show.kind !== 'pct' && (show.span === 'day' || show.span === 'month' || show.span === 'all') && <div className="lm-note">{`Capacity: ${show.span === 'day' ? 'a seventh' : show.span === 'month' ? 'about 4.3 weeks' : `the ${c?.since ? `weeks since ${c.since}` : 'weeks Codinger counted'}`} of Claude's weekly limit.`}</div>}
      {show.kind === 'tokens' && <div className="lm-note">Claude only, on all your machines: new input, cache writes, cache reads and output.</div>}
      {show.span === 'week' && show.kind !== 'pct' && <div className="lm-note">{pw ? `Week: Claude's weekly window, from ${date(pw.start)} to ${date(pw.end)}.` : 'Week: the last 7 days. Codinger does not know when Claude\'s weekly window starts yet.'}</div>}
      <hr />
      <div className="ctx-head">Agents</div>
      {all.map((p) => (
        <button key={p.id} className="lm-item lm-agent" data-pid={`limits-agent-${p.id}`} onClick={() => toggle(p.id)}>
          <span className="lm-check">{!hidden.includes(p.id) && <CheckIcon size={13} />}</span>
          <AgentLogo id={p.id} size={13} className="lm-logo" />
          <span className="lm-agent-text">
            <span>{PROVIDER_NAMES[p.id].name}{p.plan ? <span className="lm-plan"> {p.plan}</span> : null}</span>
            {lines(p).map((l, i) => <span key={i} className="lm-sub">{l}</span>)}
          </span>
        </button>
      ))}
      <div className="lm-note">The other agents count all use of their accounts, also outside Codinger.</div>
      <hr />
      <button className="lm-item" data-pid="limits-settings" onClick={openSettings}><span className="lm-check" />Plan and cost settings</button>
    </div>
  )
}
