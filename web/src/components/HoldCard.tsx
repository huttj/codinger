import { useState } from 'react'
import type { LocalApp } from '../../../shared/apps.ts'
import type { ChromeAsk, E2eAsk, Mail, OutMail, SessionMeta, StartAsk } from '../../../shared/types.ts'
import { api, globalId, select, workspaces, wsOf, here, useStore, idFrom, machineOf, labelOf } from '../store.ts'
import { CHROME_SETTING, chromeName, providerOf } from '../../../shared/providers.ts'
import { ChromeLink } from './ChromeLink.tsx'
import { shortPath } from './DirPicker.tsx'
import { renderMd } from '../util.ts'
import { cacheOf, minutes, money, toggleMoney, useNow } from '../cache.ts'
import { showApp } from './Artifacts.tsx'
import { AppIcon, CacheIcon, CacheOffIcon, CheckIcon, ChromeIcon, LockedIcon, MailIcon, XIcon } from './Icons.tsx'

// A message this session wants to send that waits for your yes or no (server/mail.ts, post()):
// the receiver is archived, in another workspace, or has an expired cache. Or a read of a session
// in another workspace (read_session). It shows as a block in the sender's transcript, where the
// agent sent it, and only there.

// The id of a held message, from the result of the send_message call that sent it.
export const heldIdOf = (text = '') => /^Held for the user's OK as `([^`]+)`/.exec(text)?.[1]

const reasonOf = (to: SessionMeta, x: Mail) =>
  x.cross ? `in workspace ${workspaces().find((w) => w.id === wsOf(to))?.name ?? ''}` : to.archived ? 'archived' : 'its prompt cache expired'

// If the receiver's context is still in its prompt cache, and what a message costs for the context alone: a
// read of the cache, or a new write of all of it. A click shows the cost in the next unit.
function SendCost({ to }: { to: SessionMeta }) {
  const c = cacheOf(to, useNow())
  if (c.left == null) return null
  const cost = money(c.cold ? c.dollars.cold : c.dollars.warm)
  return <button className={`cache-pill hold-cache ${c.cold ? 'soon' : 'warm'}`} data-pid="hold-cache" onClick={toggleMoney} aria-label={c.cold ? `Cache expired, ${cost}` : `Cached for ${minutes(c.left)}, ${cost}`}>
    {c.cold ? <><CacheOffIcon size={12} />{cost}</> : <><CacheIcon size={12} />{minutes(c.left)} · {cost}</>}</button>
}

// The block for a message that waits. A yes sends it (and takes an archived receiver out of
// the archive); a no tells this session that the message did not go.
export function HoldCard({ to, x }: { to: SessionMeta; x: Mail }) {
  if (x.read) return <ReadAsk to={to} x={x} />
  return <MessageHold to={to} x={x} />
}

function MessageHold({ to, x }: { to: SessionMeta; x: Mail }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = async (send: boolean) => {
    setBusy(true)
    try { await api(`/api/sessions/${to.id}/mail/${x.id}`, 'POST', { send, note }) } finally { setBusy(false) }
  }
  return (
    <div className="ask-card hold-card" data-hold={x.id} data-pid="hold-card">
      <div className="ask-head">
        <span className="ask-tag"><MailIcon size={11} /> {x.idle ? 'Idle note' : 'Message'}</span>
        <span className="hold-to">to <button className="link" onClick={() => select(to.id)}>{to.title}</button> <span className="muted">· {reasonOf(to, x)}</span></span>
        <SendCost to={to} />
      </div>
      {x.text && <div className="mail-text">{x.text}</div>}
      <div className="perm-actions">
        <button className="primary" disabled={busy} onClick={() => answer(true)}>Send</button>
        {!x.idle && <input placeholder="Note to this session" value={note} onChange={(e) => setNote(e.target.value)} />}
        <button className="danger" disabled={busy} onClick={() => answer(false)}>Do not send</button>
      </div>
    </div>
  )
}

// A message to a session on another machine that waits for your OK here, in the sender's session,
// before anything of it goes there (server/remotemail.ts): that machine does not let this one
// write to the receiver. Each Allow sends it at once; for this session and for all sessions, the
// next ones go without asking too (Settings → Remote access takes the second back).
export function RemoteHold({ sid, x }: { sid: string; x: OutMail }) {
  const { sessions } = useStore()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const machine = x.to.slice(0, x.to.indexOf('~'))
  const target = sessions.find((s) => s.id === here(x.to))
  const answer = async (choice: 'once' | 'session' | 'all' | 'no') => {
    setBusy(true)
    try { await api(`/api/sessions/${sid}/outbox/${x.id}`, 'POST', { choice, note }) } finally { setBusy(false) }
  }
  return (
    <div className="ask-card hold-card" data-hold={x.id} data-pid="remote-hold">
      <div className="ask-head">
        <span className="ask-tag"><MailIcon size={11} /> Message</span>
        <span className="hold-to">to {target ? <button className="link" onClick={() => select(target.id)}>{target.title}</button> : <b>{x.toTitle ?? x.to}</b>} <span className="muted">· on {labelOf(machine)}, {x.reopens ? 'archived' : 'which does not let this machine write there'}</span></span>
        {target && <SendCost to={target} />}
      </div>
      {x.text && <div className="mail-text">{x.text}</div>}
      <div className="perm-actions wrap">
        <button className="primary" disabled={busy} onClick={() => answer('once')}>{x.reopens ? 'Send' : 'Allow once'}</button>
        {!x.reopens && <button disabled={busy} onClick={() => answer('session')}>Allow for this session</button>}
        {!x.reopens && <button disabled={busy} onClick={() => answer('all')}>Allow for all sessions</button>}
        <input placeholder="Note to this session" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="danger" disabled={busy} onClick={() => answer('no')}>Do not send</button>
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

// A read of a session in another workspace (read_session) that waits for your OK. It is not a
// message: it shows as a permission block in the session that asks, where the agent called
// read_session, and only there. Allow sends the last turns to this session in a message; Deny
// tells it no. After your answer the block stays, with the answer, as the record of the request.
export function ReadAsk({ to, x }: { to: SessionMeta; x: Mail }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const decide = async (send: boolean) => {
    setBusy(true)
    try { await api(`/api/sessions/${to.id}/mail/${x.id}`, 'POST', { send, note }) } finally { setBusy(false) }
  }
  return (
    <ReadBlock target={to} title={x.title} turns={x.read?.turns} maxChars={x.read?.maxChars}>
      <div className="perm-actions">
        <button className="primary" disabled={busy} onClick={() => decide(true)}>Allow</button>
        <input placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void decide(false) }} />
        <button className="danger" disabled={busy} onClick={() => decide(false)}>Deny</button>
      </div>
    </ReadBlock>
  )
}

// The same block after your answer.
export function ReadDone({ to, turns, maxChars, allowed }: { to: string; turns?: number; maxChars?: number; allowed: boolean }) {
  const { sessions } = useStore()
  const target = sessions.find((s) => s.id === here(to))
  return (
    <ReadBlock target={target} title={to} turns={turns} maxChars={maxChars} done={allowed ? 'ok' : 'no'}>
      <div className={`hold-state ${allowed ? 'ok' : 'muted'}`}>{allowed ? <><CheckIcon size={12} /> Allowed: this session got them in a message.</> : <><XIcon size={12} /> Denied</>}</div>
    </ReadBlock>
  )
}

function ReadBlock({ target, title, turns = 1, maxChars = 3000, done, children }: { target?: SessionMeta; title: string; turns?: number; maxChars?: number; done?: 'ok' | 'no'; children: React.ReactNode }) {
  const ws = target ? workspaces().find((w) => w.id === wsOf(target))?.name : undefined
  const what = turns === 1 ? 'the last turn' : `the last ${turns} turns`
  // A link, not a button: a button cannot break across lines, and a long title must wrap with the text.
  const name = <b>“{target ? <a href={`?s=${target.id}`} onClick={(e) => { e.preventDefault(); select(target.id) }}>{target.title}</a> : title}”</b>
  return (
    <div className={`perm read-ask${done ? ` answered ${done}` : ''}`} data-pid="read-ask">
      <div className="perm-head">This session {done ? 'asked' : 'wants'} to read {what} of the session {name}{ws ? <> in the workspace <b>{ws}</b></> : null}.</div>
      <div className="read-ask-sub">Up to {maxChars.toLocaleString()} characters.{done ? '' : ' After Allow, this session gets them in a message.'}</div>
      {children}
    </div>
  )
}

// A session that this session asks to start with start_session: not its child. Start starts it
// with the prompt; Do not start tells this session no. After your answer the block stays, with
// the answer, as the record of the request; the prompt folds to two lines, and a click shows all.
export function StartCard({ sid, a }: { sid: string; a: StartAsk }) {
  const { sessions } = useStore()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(!a.started && !a.dropped)
  const decide = async (start: boolean) => {
    setBusy(true)
    try { await api(`/api/sessions/${sid}/start/${a.id}`, 'POST', { start, note }) } finally { setBusy(false) }
  }
  const made = a.started ? sessions.find((s) => s.id === idFrom(machineOf(sid), a.started!)) : undefined
  // The machine it starts on, as this page names it.
  const at = a.machine ? machineOf(idFrom(machineOf(sid), `${a.machine}~`)) : undefined
  const done = a.started ? 'sent' : a.dropped ? 'dropped' : ''
  return (
    <div className={`ask-card hold-card${done ? ` answered ${done}` : ''}`} data-pid="start-card">
      <div className="ask-head">
        <span className="ask-tag"><MailIcon size={11} /> New session</span>
        <span className="hold-to">{made ? <button className="link" onClick={() => select(made.id)}>{made.title}</button> : <b>{a.title}</b>} <span className="muted">· not a child{a.machine ? ` · on ${labelOf(a.machine)}` : ''} · {shortPath(a.cwd, at)}{a.provider !== 'claude' ? ` · ${a.provider}` : ''}{a.model ? ` · ${a.model}` : ''}{a.browser ? ' · Claude in Chrome' : ''}</span></span>
        {done && <span className={`hold-state ${a.started ? 'ok' : 'muted'}`}>{a.started ? <><CheckIcon size={12} /> Started</> : <><XIcon size={12} /> Not started</>}</span>}
      </div>
      <div className={`mail-text md${open ? '' : ' clamp'}`} onClick={() => done && setOpen(!open)} dangerouslySetInnerHTML={{ __html: renderMd(a.prompt) }} />
      {!done && (
        <div className="perm-actions">
          <button className="primary" disabled={busy} onClick={() => decide(true)}>Start</button>
          <input placeholder="Note to this session" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="danger" disabled={busy} onClick={() => decide(false)}>Do not start</button>
        </div>
      )}
    </div>
  )
}

// What the agent asked for with hub_encryption (server/e2etool.ts): encryption on, or an "encrypted only"
// mark. Only a page that may see the encryption settings can say yes or no.
export function EncryptionAsk({ sid, a }: { sid: string; a: E2eAsk }) {
  const { machines, artifacts } = useStore()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const machine = machineOf(sid), e = machines[machine]?.e2e
  const answer = async (yes: boolean) => { setBusy(true); try { await api(`/api/sessions/${sid}/encryption/${a.id}`, 'POST', { yes, note }) } catch { /* shown */ } finally { setBusy(false) } }
  const title = a.artifact && (artifacts.find((x) => x.name === globalId(machine, a.artifact!))?.title ?? a.artifact)
  const what = a.what === 'enable' ? 'Turn on end-to-end encryption' : `Mark ${a.what === 'session' ? 'this session' : `“${title}”`} “encrypted only”`
  return (
    <div className={`ask-card hold-card${a.answer ? ` answered ${a.answer === 'yes' ? 'sent' : 'dropped'}` : ''}`} data-pid="encryption-ask">
      <div className="ask-head">
        <span className="ask-tag"><LockedIcon size={11} /> Encryption</span>
        <span className="hold-to"><b>{what}</b></span>
        {a.answer && <span className={`hold-state ${a.answer === 'yes' ? 'ok' : 'muted'}`}>{a.answer === 'yes' ? <><CheckIcon size={12} /> Yes</> : <><XIcon size={12} /> Not now</>}</span>}
      </div>
      <div className="mail-text">{a.reason}</div>
      {!a.answer && (e ? <>
        {a.what !== 'enable' && <div className="hold-cost">Only paired browsers and machines then see more than its name through the hub.{e.level === 'off' ? ' This also turns encryption on.' : ''}</div>}
        {!e.devices.some((d) => d.kind === 'web') && <div className="hold-cost">No browser is paired yet. Pair one in Settings → Remote access.</div>}
        <div className="perm-actions">
          <button className="primary" disabled={busy} onClick={() => void answer(true)}>Yes</button>
          <input placeholder="Note to this session" value={note} onChange={(x) => setNote(x.target.value)} />
          <button disabled={busy} onClick={() => void answer(false)}>Not now</button>
        </div>
      </> : <div className="hold-cost">Answer this in Codinger on {labelOf(machine)} itself, or in a paired browser.</div>)}
    </div>
  )
}

// The agent asks for your Chrome (use_chrome, server/chrome.ts), once for the session.
export function ChromeCard({ sid, a }: { sid: string; a: ChromeAsk }) {
  const m = useStore().sessions.find((s) => s.id === sid), id = m ? providerOf(m) : 'claude'
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = async (yes: boolean) => { setBusy(true); try { await api(`/api/sessions/${sid}/chrome/${a.id}`, 'POST', { yes, note }) } catch { /* shown */ } finally { setBusy(false) } }
  return (
    <div className={`ask-card hold-card${a.answer ? ` answered ${a.answer === 'yes' ? 'sent' : 'dropped'}` : ''}`} data-pid="chrome-ask">
      <div className="ask-head">
        <span className="ask-tag"><ChromeIcon size={11} /> Chrome</span>
        <span className="hold-to"><b>{chromeName(id)}, for this session</b></span>
        {a.answer && <span className={`hold-state ${a.answer === 'yes' ? 'ok' : 'muted'}`}>{a.answer === 'yes' ? <><CheckIcon size={12} /> Allowed</> : <><XIcon size={12} /> Not allowed</>}</span>}
      </div>
      <div className="mail-text">{a.reason}</div>
      {!a.answer && <>
        <div className="hold-cost">The agent can then work in your Chrome with your sign-ins, until you turn it off in the session’s menu.</div>
        {id !== 'claude' && <div className="hold-setup">Chrome must allow it too. Turn on remote debugging once at <ChromeLink url={CHROME_SETTING} text={CHROME_SETTING} />, and press Allow when Chrome asks.</div>}
        <div className="perm-actions">
          <button className="primary" disabled={busy} onClick={() => void answer(true)}>Allow</button>
          <input placeholder="Note to this session" value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="danger" disabled={busy} onClick={() => void answer(false)}>Do not allow</button>
        </div>
      </>}
    </div>
  )
}

// A local app that this session asks to open (open_app, server/apps.ts): what it is, your Open or Do not
// open, and then its state, with Show and Close.
export function AppAsk({ sid, a }: { sid: string; a: LocalApp }) {
  const { machines, sessions } = useStore()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [only, setOnly] = useState(!!a.encryptedOnly)
  const machine = machineOf(sid), e = machines[machine]?.e2e
  const answer = async (open: boolean) => { setBusy(true); try { await api(`/api/sessions/${sid}/app/${a.id}`, 'POST', { open, note, ...(open && e ? { encryptedOnly: only } : {}) }) } catch { /* shown */ } finally { setBusy(false) } }
  const done = a.state !== 'asked'
  return (
    <div className={`ask-card hold-card${done ? ` answered ${a.state === 'open' ? 'sent' : 'dropped'}` : ''}`} data-pid="app-ask">
      <div className="ask-head">
        <span className="ask-tag"><AppIcon size={11} /> App</span>
        <span className="hold-to"><b>{a.name}</b> <span className="muted">· port {a.port}{machine ? ` on ${labelOf(machine)}` : ''} · {a.write ? 'can also change data' : 'read only (GET)'}{a.encryptedOnly && done ? ' · encrypted only' : ''}</span></span>
        {done && <span className={`hold-state ${a.state === 'open' ? 'ok' : 'muted'}`}>{a.state === 'open' ? <><CheckIcon size={12} /> Open</> : <><XIcon size={12} /> {a.state === 'no' ? 'Not opened' : 'Closed'}</>}</span>}
      </div>
      <div className="mail-text">{a.reason}</div>
      {a.why && <div className="hold-cost">{a.why}.</div>}
      {!done && <>
        <div className="app-program muted">Program: {a.program ? <code>{a.program}</code> : 'this machine does not say'}</div>
        {a.start && <div className="app-program muted">Start command: <code>{a.start.command}</code> in <code>{shortPath(a.start.cwd, machine)}</code></div>}
        {a.replaces && <div className="muted">It takes the place of “{sessions.find((s) => s.id === sid)?.apps?.find((x) => x.id === a.replaces)?.name ?? 'an older app'}”.</div>}
        <div className="muted">After Open, your browsers and machines that see this session can use this port. Nothing else on the machine opens.{a.start ? ' Those that can write to this session can also stop the app, and start it with this command, with no agent turn.' : ''}</div>
        <label className="toggle app-only"><input type="checkbox" checked={only} disabled={!e} onChange={(x) => setOnly(x.target.checked)} /> Encrypted only: through the hub, only paired browsers and machines can open it{e?.level === 'off' ? ' (encryption is off now)' : ''}</label>
        <div className="perm-actions">
          <button className="primary" disabled={busy} onClick={() => void answer(true)}>Open</button>
          <input placeholder="Note to this session" value={note} onChange={(x) => setNote(x.target.value)} />
          <button className="danger" disabled={busy} onClick={() => void answer(false)}>Do not open</button>
        </div>
      </>}
      {a.state === 'open' && <div className="perm-actions"><button onClick={() => showApp(sid, a.id)}>Show</button><button className="danger" disabled={busy} onClick={() => void answer(false)}>Close</button></div>}
    </div>
  )
}
