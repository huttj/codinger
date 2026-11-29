import { useState } from 'react'
import type { Mail, SessionMeta } from '../../../shared/types.ts'
import { api, select, workspaces, wsOf, here, useStore } from '../store.ts'
import { kTokens } from '../util.ts'
import { cacheOf, moneyLong } from '../cache.ts'
import { CheckIcon, MailIcon, XIcon } from './Icons.tsx'

// A message this session wants to send that waits for your yes or no (server/mail.ts, post()):
// the receiver is archived, in another workspace, or has an expired cache. It shows as a block
// in the sender's transcript, where the agent sent it, and only there.

// The id of a held message, from the result of the send_message call that sent it.
export const heldIdOf = (text = '') => /^Held for the user's OK as `([^`]+)`/.exec(text)?.[1]

const reasonOf = (to: SessionMeta, x: Mail) =>
  x.cross ? `in workspace ${workspaces().find((w) => w.id === wsOf(to))?.name ?? ''}` : to.archived ? 'archived' : 'its prompt cache expired'

// The block for a message that waits. A yes sends it (and takes an archived receiver out of
// the archive); a no tells this session that the message did not go.
export function HoldCard({ to, x }: { to: SessionMeta; x: Mail }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const cache = cacheOf(to, Date.now())
  const answer = async (send: boolean) => {
    setBusy(true)
    try { await api(`/api/sessions/${to.id}/mail/${x.id}`, 'POST', { send, note }) } finally { setBusy(false) }
  }
  return (
    <div className="ask-card hold-card" data-hold={x.id} data-pid="hold-card">
      <div className="ask-head">
        <span className="ask-tag"><MailIcon size={11} /> {x.idle ? 'Idle note' : 'Message'}</span>
        <span className="hold-to">to <button className="link" onClick={() => select(to.id)}>{to.title}</button> <span className="muted">· {reasonOf(to, x)}</span></span>
      </div>
      {cache.cold && <div className="hold-cost">It writes {kTokens(to.context.used)} tokens to its cache again: about {moneyLong(cache.dollars.cold)}.</div>}
      {x.text && <div className="mail-text">{x.text}</div>}
      <div className="perm-actions">
        <button className="primary" disabled={busy} onClick={() => answer(true)}>Send</button>
        {!x.idle && <input placeholder="Note to this session" value={note} onChange={(e) => setNote(e.target.value)} />}
        <button className="danger" disabled={busy} onClick={() => answer(false)}>Do not send</button>
      </div>
    </div>
  )
}

// The same block after your answer: the text folds to two lines; a click shows all of it.
export function HoldDone({ to, text, sent }: { to: string; text: string; sent: boolean }) {
  const { sessions } = useStore()
  const [open, setOpen] = useState(false)
  const target = sessions.find((s) => s.id === here(to))
  return (
    <div className={`ask-card hold-card answered${sent ? ' sent' : ' dropped'}`} data-pid="hold-card">
      <div className="ask-head">
        <span className="ask-tag"><MailIcon size={11} /> Message</span>
        <span className="hold-to">to {target ? <button className="link" onClick={() => select(target.id)}>{target.title}</button> : to}</span>
        <span className={`hold-state ${sent ? 'ok' : 'muted'}`}>{sent ? <><CheckIcon size={12} /> Sent</> : <><XIcon size={12} /> Not sent</>}</span>
      </div>
      {text && <div className={`mail-text${open ? '' : ' clamp'}`} onClick={() => setOpen(!open)}>{text}</div>}
    </div>
  )
}
