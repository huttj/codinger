// Codinger's own dialog for a yes or no, in place of the browser's confirm():
//   if (!await confirmDialog({ title: 'Discard your changes?', action: 'Discard' })) return
// It resolves to false on Cancel, Esc or a click beside it.

import { useEffect, useState } from 'react'
import { useEscape } from '../escape.ts'

// code: text to show as it is, in a monospace block under the body (a command, a path).
type Ask = { title: string; body?: string; code?: string; action: string; cancel?: string; danger?: boolean }
type Open = Ask & { done(yes: boolean): void }

let current: Open | null = null
let show: (o: Open | null) => void = () => {}

export function confirmDialog(ask: Ask): Promise<boolean> {
  current?.done(false)
  return new Promise((ok) => {
    const o: Open = { ...ask, done(yes) { if (current === o) { current = null; show(null) } ok(yes) } }
    current = o
    show(o)
  })
}

// Once, at the end of the app (main.tsx).
export function ConfirmDialog() {
  const [o, setO] = useState<Open | null>(current)
  useEffect(() => { show = setO; return () => { show = () => {} } }, [])
  return o && <Dialog key={o.title} o={o} />
}

function Dialog({ o }: { o: Open }) {
  useEscape(() => o.done(false))
  // The focus goes back to where it was.
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => () => { if (before?.isConnected) before.focus() }, [])
  return (
    <div className="modal-back confirm-back" onMouseDown={(e) => { if (e.target === e.currentTarget) o.done(false) }}>
      <div className="modal compact-modal" role="alertdialog" aria-label={o.title} data-pid="confirm-dialog">
        <h2>{o.title}</h2>
        {o.body && <p className="muted">{o.body}</p>}
        {o.code && <pre className="confirm-code">{o.code}</pre>}
        <div className="modal-actions">
          <button onClick={() => o.done(false)}>{o.cancel ?? 'Cancel'}</button>
          <button className={o.danger ? 'danger' : 'primary'} autoFocus onClick={() => o.done(true)}>{o.action}</button>
        </div>
      </div>
    </div>
  )
}
