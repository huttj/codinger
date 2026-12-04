// Autopilot (server/autopilot.ts), in the session menu: a goal and a budget to
// start it; while it runs, what is left, and a button to turn it off.

import { useState } from 'react'
import type { BudgetUnit, SessionMeta } from '../../../shared/types.ts'
import { api, useStore } from '../store.ts'
import { pct } from '../cache.ts'
import { PROVIDER_NAMES } from '../../../shared/providers.ts'

const UNITS: { v: BudgetUnit; label: string }[] = [
  { v: 'sevenDay', label: '% of weekly limit' },
  { v: 'fiveHour', label: '% of 5-hour limit' },
  { v: 'usd', label: 'dollars (API prices)' },
]
const AUTO = ['auto', 'bypassPermissions']

export const budgetLabel = (unit: BudgetUnit, x: number) =>
  unit === 'usd' ? `$${x.toFixed(2)}` : `${pct(x * 100)} of ${unit === 'fiveHour' ? '5h' : '7d'}`

// The panel in the session menu (SessionView.tsx): a goal and a budget to start it, or what is
// left and Turn off while it runs. onClose: it started or stopped.
export function AutopilotPanel({ m, onClose }: { m: SessionMeta; onClose(): void }) {
  const st = useStore()
  const ap = m.autopilot
  const on = !!ap && !ap.ended
  const [goal, setGoal] = useState('')
  const [unit, setUnit] = useState<BudgetUnit>(ap?.unit ?? 'sevenDay')
  const [amount, setAmount] = useState(() => ap ? String(ap.unit === 'usd' ? ap.budget : +(ap.budget * 100).toFixed(2)) : '5')
  const auto = AUTO.includes(m.permissionMode)
  const n = Number(amount)
  const valid = n > 0 && (unit === 'usd' || n <= 100)
  // Another agent: its own plan limits, and no dollars (Codinger has no prices for its models).
  const limits = m.provider ? st.usage.agents?.[m.provider] : st.usage
  const used = unit === 'usd' ? null : limits?.[unit] ?? null
  // Dollars for another agent only when Codinger priced its model (it has spent dollars).
  const units = UNITS.filter((u) => m.provider ? (u.v === 'usd' ? !!m.spend?.usd : limits?.[u.v] != null || unit === u.v) : u.v !== 'fiveHour' || !st.usage.noFiveHour || unit === 'fiveHour')
  const agent = m.provider ? PROVIDER_NAMES[m.provider].name : 'Claude'
  const start = async () => {
    await api(`/api/sessions/${m.id}/autopilot`, 'POST', { goal, unit, budget: unit === 'usd' ? n : n / 100 })
    setGoal('')
    onClose()
  }
  return (
    <div className="menu autopilot-pop">
      {on ? (
        <>
          <div><b>Goal:</b> {ap!.goal || 'the task so far'}</div>
          <div className="muted">Used {budgetLabel(ap!.unit, ap!.used)} of {budgetLabel(ap!.unit, ap!.budget)} in {ap!.turns} {ap!.turns === 1 ? 'turn' : 'turns'}. The budget is checked between turns.</div>
          <div className="autopilot-row"><button className="danger" onClick={() => { onClose(); void api(`/api/sessions/${m.id}/autopilot`, 'DELETE') }}>Turn off</button></div>
        </>
      ) : (
        <>
          <div className="muted">After each turn, Codinger tells {agent} to go on, until the budget is spent or {agent} stops to ask you.</div>
          {ap?.ended && <div className="muted">Last run ended: {ap.ended.reason}.</div>}
          <textarea rows={3} placeholder={m.started ? 'Goal (empty: go on with the task so far)' : 'Goal'} value={goal} onChange={(e) => setGoal(e.target.value)} />
          <div className="autopilot-row">
            <span>Budget</span>
            <input type="number" min={0} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <select value={unit} onChange={(e) => setUnit(e.target.value as BudgetUnit)}>
              {units.map((u) => <option key={u.v} value={u.v}>{u.label}</option>)}
            </select>
          </div>
          {used != null && <div className="muted">You used {pct(used * 100)} of this limit so far.</div>}
          {m.provider && !units.length && <div className="muted">{PROVIDER_NAMES[m.provider].cli} reports no plan limits, so autopilot has no budget to count against.</div>}
          {!auto && (
            <div className="autopilot-row warn">
              Autopilot needs auto mode.
              <button onClick={() => void api(`/api/sessions/${m.id}`, 'PATCH', { permissionMode: 'auto' })}>Switch to auto mode</button>
            </div>
          )}
          <div className="autopilot-row"><button className="primary" disabled={!auto || !valid || !units.some((u) => u.v === unit) || (!m.started && !goal.trim())} onClick={() => void start()}>Start autopilot</button></div>
        </>
      )}
    </div>
  )
}

// While autopilot runs, the header says so; a click opens its panel in the menu.
export const autopilotOn = (m: SessionMeta) => !!m.autopilot && !m.autopilot.ended
