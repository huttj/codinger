// The sidebar footer's plan limits, and the menu a click on them opens: what the footer shows
// (all plans as one share, each plan's weekly or 5-hour share, or Claude's API dollars in a
// window), which agents it counts, and each agent's limits in full. The choices are kept in the
// browser (codinger.limitsView, codinger.limitsHidden).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogos.tsx'
import { CheckIcon } from './Icons.tsx'
import { useCosts } from './CostPanel.tsx'
import { changed, state, useStore } from '../store.ts'
import { rollUp, suggestedPrice } from '../../../shared/agentplans.ts'
import { daysAgo, money, type CostsReply } from '../../../shared/costs.ts'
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

// What the footer shows. usd-*: Claude's API work in the current window at API prices, from the
// meter's rate (the share of the limit one dollar uses); the other CLIs report no dollars.
// plan-week: what you pay, in the share you used: each priced plan's share of its window times
// what you pay for that window (a week of the monthly price, or the month for a monthly quota).
// tokens-week: the tokens of Claude's calls in the last 7 days, on all your machines (the usage
// ledger, server/usage.ts): new input, cache writes, cache reads and output.
type View = 'together' | 'week' | 'five' | 'usd-week' | 'usd-five' | 'plan-week' | 'tokens-week'
const VIEWS: { v: View; label: string }[] = [
  { v: 'together', label: 'All plans together' },
  { v: 'week', label: 'Weekly, each agent' },
  { v: 'five', label: '5-hour, each agent' },
  { v: 'usd-week', label: 'API dollars, week' },
  { v: 'usd-five', label: 'API dollars, 5 hours' },
  { v: 'plan-week', label: 'Plan dollars, week' },
  { v: 'tokens-week', label: 'Tokens, 7 days' },
]
// How costs show for each view (state.money): a share of the weekly or 5-hour limit, API dollars,
// dollars at your effective rate (what the plan dollars are), or tokens.
const MONEY: Record<View, typeof state.money> = { together: 'week', week: 'week', five: 'pct', 'usd-week': 'usd', 'usd-five': 'usd', 'plan-week': 'eff', 'tokens-week': 'tokens' }
const readView = (): View => { const v = localStorage.getItem('codinger.limitsView'); return VIEWS.some((x) => x.v === v) ? v as View : 'together' }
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

// Claude's tokens in the last 7 days, from the costs reply; null before it came.
function weekTokens(c: CostsReply | null): number | null {
  if (!c?.tokens) return null
  const from = daysAgo(6)
  return Object.entries(c.tokens).reduce((n, [d, x]) => d >= from ? n + x : n, 0) || null
}
const tokensText = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : kTokens(n)

// Whether a view has data for the plans you show. The menu lists only the views that have, and
// the footer shows "All plans together" while the view you picked has none (it comes back when
// its data does).
function hasData(v: View, plans: Plan[], u: Usage, c: CostsReply | null): boolean {
  const claude = plans.some((p) => p.id === 'claude')
  switch (v) {
    case 'together': return true
    case 'week': return plans.some((p) => (p.week ?? p.month) != null)
    case 'five': return plans.some((p) => p.five != null)
    case 'usd-week': return claude && !!dollars(u, 'sevenDay')
    case 'usd-five': return claude && !!dollars(u, 'fiveHour')
    case 'plan-week': return !!plansDollars(plans)
    case 'tokens-week': return claude && weekTokens(c) != null
  }
}

export function LimitsRollUp({ u, openSettings }: { u: Usage; openSettings(): void }) {
  const st = useStore()
  const c = useCosts()
  const [view, setView] = useState(readView)
  const [hidden, setHidden] = useState(readHidden)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const all = plansOf(u, st.settings, c?.plan?.usd ?? null)
  if (!all.length) return null
  const plans = all.filter((p) => !hidden.includes(p.id))
  const shows = hasData(view, plans, u, c) ? view : 'together'
  const pick = (v: View) => {
    setView(v); localStorage.setItem('codinger.limitsView', v)
    // The footer's view is how costs show everywhere too (sessions, artifacts; web/src/cache.ts).
    const m = MONEY[v]
    state.money = m === 'pct' && u.noFiveHour ? 'week' : m
    localStorage.setItem('codinger.money', JSON.stringify(state.money)); changed()
  }
  const toggle = (id: ProviderId) => {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
    setHidden(next); localStorage.setItem('codinger.limitsHidden', JSON.stringify(next))
  }
  return (
    <>
      <div className="usage" data-pid="limits-rollup" ref={anchor} onClick={() => setOpen(!open)}>
        <Face u={u} plans={plans} view={shows} c={c} />
      </div>
      {open && <LimitsMenu at={anchor.current} u={u} c={c} all={all} hidden={hidden} view={shows} pick={pick} toggle={toggle} openSettings={() => { setOpen(false); openSettings() }} onClose={() => setOpen(false)} />}
    </>
  )
}

// What the footer shows for the view: one number, or one for each agent with its logo.
function Face({ u, plans, view, c }: { u: Usage; plans: Plan[]; view: View; c: CostsReply | null }) {
  if (!plans.length) return <span>Limits</span>
  const many = plans.length > 1
  // A 5-hour share close to its limit shows next to the other views.
  const hot = view === 'five' ? undefined : plans.filter((p) => (p.five ?? 0) >= 0.8).sort((a, b) => b.five! - a.five!)[0]
  const hotPart = hot && <><span className="usage-dot">·</span><span className={level(hot.five!)}>5h {pct(hot.five!)}{many ? ` ${PROVIDER_NAMES[hot.id].name}` : ''}</span></>
  if (view === 'together') {
    const r = rollUp(plans.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd })))!
    // The logos of the plans in the number: a plan with no price is not in it while another has one.
    const counted = r.weighted ? plans.filter((p) => p.usd != null && p.usd > 0) : plans
    return <>
      {counted.length > 1 && <span className="usage-logos">{counted.map((p) => <AgentLogo key={p.id} id={p.id} size={10} />)}</span>}
      <span className={level(Math.max(...counted.map(shareOf)))}>{pct(r.share)}</span>
      {hotPart}
    </>
  }
  if (view === 'week' || view === 'five') {
    const each = plans.map((p) => ({ p, x: view === 'five' ? p.five : p.week ?? p.month })).filter((e) => e.x != null)
    if (!each.length) return <span>{view === 'five' ? '5h' : '7d'} –</span>
    return <>
      <span>{view === 'five' ? '5h' : '7d'}</span><span className="usage-dot">·</span>
      {each.map(({ p, x }) => <span key={p.id} className={`usage-each ${level(x!)}`}>{many && <AgentLogo id={p.id} size={10} />}{pct(x!)}</span>)}
      {hotPart}
    </>
  }
  if (view === 'tokens-week') return <>
    <span>7d</span><span className="usage-dot">·</span><span>{tokensText(weekTokens(c) ?? 0)}</span>
    {hotPart}
  </>
  const d = view === 'plan-week' ? plansDollars(plans) : plans.some((p) => p.id === 'claude') ? dollars(u, view === 'usd-five' ? 'fiveHour' : 'sevenDay') : null
  return <>
    <span>{view === 'usd-five' ? '5h' : '7d'}</span><span className="usage-dot">·</span>
    <span className={d ? level(d.used / d.whole) : ''}>{d ? `${money(d.used)} / ${money(d.whole)}` : '$ –'}</span>
    {hotPart}
  </>
}

function LimitsMenu({ at, u, c, all, hidden, view, pick, toggle, openSettings, onClose }: {
  at: HTMLElement | null; u: Usage; c: CostsReply | null; all: Plan[]; hidden: ProviderId[]; view: View
  pick(v: View): void; toggle(id: ProviderId): void; openSettings(): void; onClose(): void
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
  // Above the footer, centered on it, inside the window.
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  useLayoutEffect(() => {
    const a = at?.getBoundingClientRect(), r = box.current?.getBoundingClientRect()
    if (!a || !r) return
    setPos({ left: Math.max(6, Math.min(a.left + a.width / 2 - r.width / 2, innerWidth - r.width - 6)), bottom: innerHeight - a.top + 6 })
  }, [at])
  const shown = all.filter((p) => !hidden.includes(p.id))
  const r = shown.length ? rollUp(shown.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd }))) : null
  const unpriced = shown.filter((p) => p.usd == null).map((p) => PROVIDER_NAMES[p.id].name)
  const week = dollars(u, 'sevenDay'), five = dollars(u, 'fiveHour')
  const value = (v: View) => {
    if (v === 'together') return r ? pct(r.share) : ''
    if (v === 'tokens-week') return tokensText(weekTokens(c) ?? 0)
    if (v === 'week' || v === 'five') return shown.map((p) => v === 'five' ? p.five : p.week ?? p.month).filter((x) => x != null).map((x) => pct(x!)).join(' · ')
    const d = v === 'plan-week' ? plansDollars(shown) : v === 'usd-week' ? week : five
    return d ? `${money(d.used)} of ${money(d.whole)}` : ''
  }
  // A plan's dollars on one line, its price on the next.
  const planLines = (p: Plan) => {
    const d = planDollars(p)
    return [d && p.usd ? `Plan ${money(d.used)} of ${money(d.whole)} this ${d.month ? 'month' : 'week'}` : '', `${money(p.usd!)} a month${p.suggested ? ' (list price, not confirmed)' : ''}`]
  }
  const when = (t?: number) => t ? new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  const lines = (p: Plan) => {
    const d = p.id === 'claude' ? { week, five } : {}
    return [
      p.five != null ? `5-hour ${pct(p.five)}${d.five ? ` · API ${money(d.five.used)} of ${money(d.five.whole)}` : ''}${p.resets?.fiveHour ? ` · resets ${when(p.resets.fiveHour)}` : ''}` : '',
      p.week != null ? `Weekly ${pct(p.week)}${d.week ? ` · API ${money(d.week.used)} of ${money(d.week.whole)}` : ''}${p.resets?.sevenDay ? ` · resets ${when(p.resets.sevenDay)}` : ''}` : '',
      p.month != null ? `Monthly ${pct(p.month)}${p.resets?.month ? ` · resets ${when(p.resets.month)}` : ''}` : '',
      ...(p.usd == null ? ['No price yet, so not in “All plans together”'] : planLines(p)),
    ].filter(Boolean)
  }
  return (
    <div className="menu ctx-menu limits-menu" ref={box} data-pid="limits-menu" style={pos ?? { left: -9999, bottom: 0 }}>
      <div className="ctx-head">Show</div>
      {VIEWS.filter((x) => hasData(x.v, shown, u, c)).map((x) => (
        <button key={x.v} className="lm-item" data-pid={`limits-view-${x.v}`} onClick={() => pick(x.v)}>
          <span className="lm-check">{view === x.v && <CheckIcon size={13} />}</span>
          <span>{x.label}</span>
          <span className="lm-val">{value(x.v)}</span>
        </button>
      ))}
      {view === 'together' && r && <div className="lm-note">
        {r.weighted ? 'Each plan counts by what you pay for it a month.' : 'No plan has a price yet, so this is the most used plan.'}
        {r.weighted && unpriced.length ? ` Not in the number: ${unpriced.join(', ')} (no price).` : ''}
      </div>}
      {view === 'plan-week' && <div className="lm-note">The share of each plan's window you used, times what that window costs you: a week is 12/52 of the monthly price.{unpriced.length ? ` Not in it: ${unpriced.join(', ')} (no price).` : ''}</div>}
      {view.startsWith('usd') && <div className="lm-note">{week || five ? 'Claude only, at API prices. The other agents report no dollars.' : 'Codinger does not know your Claude limits in dollars yet. It learns them as you use Claude Code.'}</div>}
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
