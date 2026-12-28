// Start fresh from notes (server/fresh.ts): the dialog, and the offer above the message box when
// the context is large.

import { useEffect, useState } from 'react'
import type { SessionMeta } from '../../../shared/types.ts'
import { KEEP_WARM } from '../../../shared/notes.ts'
import { api, useStore } from '../store.ts'
import { cacheOf, moneyLong, useNow } from '../cache.ts'
import { useEscape } from '../escape.ts'
import { kTokens } from '../util.ts'

// The dialog is in the session's head (SessionView.tsx), which listens for this.
export const openFresh = (sid: string) => window.dispatchEvent(new CustomEvent('codinger:fresh', { detail: { sid } }))

export function FreshDialog({ m, onClose }: { m: SessionMeta; onClose(): void }) {
  useEscape(onClose)
  const now = useNow()
  const [notes, setNotes] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { void api<{ text: string | null }>(`/api/sessions/${m.id}/notes`, 'GET').then((r) => setNotes(!!r.text)).catch(() => {}) }, [m.id])
  const cache = cacheOf(m, now)
  const inTurn = m.status === 'working' || m.status === 'permission'
  const go = async (asIs: boolean) => {
    setBusy(true)
    setErr(null)
    try { await api(`/api/sessions/${m.id}/notes/fresh`, 'POST', { asIs }); onClose() }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false) }
  }
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal compact-modal fresh-modal" data-pid="fresh-dialog">
        <h2>Start fresh from notes?</h2>
        <p className="muted">The agent brings its notes up to date. Then it starts with an empty context, the notes and your last three messages.</p>
        <p className="muted">The session keeps its id, name, board, child sessions, tasks and costs. The conversation stays here and in the search.</p>
        {!m.provider && cache.cold && <p className="compact-cold">The prompt cache has expired. To update the notes, the agent reads all {kTokens(m.context.used)} tokens at full price, about {moneyLong(cache.dollars.cold)}.</p>}
        {!!m.background?.length && <p className="compact-cold">This stops the agent's background work: {m.background.map((t) => t.label || t.type).join(', ')}.</p>}
        {err && <div className="notice error">{err}</div>}
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          {notes && <button disabled={busy || inTurn} onClick={() => void go(true)}>Use notes as they are</button>}
          <button className="primary" autoFocus disabled={busy || inTurn} onClick={() => void go(false)}>Start fresh</button>
        </div>
      </div>
    </div>
  )
}

// "Not now" holds until the context has grown by this much more.
const AGAIN = 100_000
const KEY = 'codinger.freshLater'
const later = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } }

// The context is large and nothing is open: no turn, no question, no task, no autopilot.
export function FreshOffer({ m, open }: { m: SessionMeta; open: number }) {
  const st = useStore()
  const [, again] = useState(0)
  const quiet = m.status === 'idle' || m.status === 'waiting'
  if (m.kind !== 'worker' || m.archived || !m.started || !quiet || open || m.pendingAsks || m.background?.length) return null
  if (m.context.used < (st.settings.keepWarmMax ?? KEEP_WARM.max) || (m.autopilot && !m.autopilot.ended)) return null
  if (st.tasks.some((t) => t.sid === m.id && !t.ended)) return null
  if (m.context.used < (later()[m.id] ?? 0) + AGAIN && later()[m.id]) return null
  const notNow = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...later(), [m.id]: m.context.used })) } catch { /* no storage */ } again((x) => x + 1) }
  return (
    <div className="cache-guard prompt-notice" data-pid="fresh-offer">
      <span><b>The context is large: {kTokens(m.context.used)} tokens.</b> If this piece of work is done, start fresh from the notes.</span>
      <button className="link" onClick={notNow}>Not now</button>
      <button className="primary" onClick={() => openFresh(m.id)}>Start fresh…</button>
    </div>
  )
}
