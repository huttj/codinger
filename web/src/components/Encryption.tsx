// End-to-end encryption through the hub, as you see it (docs/hub-encryption-design.md): the lock of
// each machine, the banner when an encrypted connection fails, the pairing dialogs, and the setting
// with the list of paired browsers and machines (Settings → Remote access).

import { useState } from 'react'
import { LEVELS, type Device, type E2eLevel, type E2eState } from '../../../shared/e2e.ts'
import { answerPairing, browserPairing, cancelPairing, goEncrypted, goPlain, lastLevel, paired, pairWith } from '../e2e.ts'
import { api, changed, knownMachines, labelOf, LOCAL, lockOf, machineList, state, useStore } from '../store.ts'
import { useEscape } from '../escape.ts'
import { confirmDialog } from './ConfirmDialog.tsx'
import { LockedIcon, ShieldAlertIcon, UnlockedIcon } from './Icons.tsx'

const call = (machine: string, what: string, body: unknown = {}) => api<E2eState>(`/api/remote/e2e/${what}`, 'POST', body, machine)
const nameOf = (machine: string) => machine ? labelOf(machine) : state.self ? labelOf(state.self) : 'this machine'
const openSettings = () => { state.settingsPage = 'remote'; changed() }
const showCode = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`

const SAYS = { locked: 'Encrypted end to end', open: 'Not encrypted end to end', failed: 'No encrypted connection' }
export function LockMark({ machine }: { machine: string }) {
  useStore()
  const l = lockOf(machine)
  if (!l) return null
  const Icon = l.lock === 'locked' ? LockedIcon : l.lock === 'open' ? UnlockedIcon : ShieldAlertIcon
  return <button className={`lock-mark ${l.lock}`} data-pid={`lock-${machine}`} aria-label={SAYS[l.lock]} data-tip={SAYS[l.lock]} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); openSettings() }}><Icon size={13} /></button>
}

// A machine that this page cannot reach with encryption. Nothing goes to it until you choose.
export function EncryptionBanner() {
  const st = useStore()
  const m = machineList().find((x) => x.name !== LOCAL && lockOf(x.name)?.lock === 'failed')?.name
  const l = m && lockOf(m)
  if (!m || !l) return null
  const required = st.web ? l.why === 'pair' || lastLevel(m) === 'required' : st.machines[LOCAL]?.e2e?.level === 'required'
  const plain = () => { if (st.web) goPlain(m); else void call(LOCAL, 'plain', { machine: m, on: true }) }
  const pair = () => { if (st.web) void pairWith(m); else openSettings() }
  const again = () => { if (st.web) goEncrypted(m); else void call(LOCAL, 'plain', { machine: m, on: false }) }
  return (
    <div className="signin restart st-failed" data-pid="encryption-banner">
      <span><b>{l.why === 'pair' ? `Pair this browser with ${labelOf(m)}.` : `No encrypted connection to ${labelOf(m)}.`}</b> {l.problem}</span>
      <span className="banner-btns">
        {!required && <button onClick={plain}>Continue without encryption</button>}
        {l.why !== 'pair' && <button className={l.why === 'unknown' ? '' : 'primary'} onClick={again}>Try again</button>}
        {(l.why === 'pair' || l.why === 'unknown') && <button className="primary" onClick={pair}>{l.why === 'pair' ? 'Pair this browser' : 'Pair again'}</button>}
      </span>
    </div>
  )
}

// A session or an artifact marked "encrypted only" (server/e2etool.ts): in a page with no encrypted
// connection, this is all of it.
export function LockedNote({ what, title, machine }: { what: string; title: string; machine: string }) {
  return (
    <div className="empty locked-note" data-pid="locked-note">
      <LockedIcon size={22} />
      <p><b>{title}</b></p>
      <p>This {what} is encrypted only. This browser has no encrypted connection to {labelOf(machine)}.</p>
      <button className="primary" onClick={() => { if (!state.web) openSettings(); else if (paired(machine)) goEncrypted(machine); else void pairWith(machine) }}>{state.web && paired(machine) ? 'Use encryption' : 'Pair this browser'}</button>
    </div>
  )
}
export const OnlyMark = () => <span className="only-mark" data-tip="Encrypted only: through the hub, only paired browsers and machines see it" aria-label="Encrypted only"><LockedIcon size={13} /></span>

// ---- pairing --------------------------------------------------------------------------

function CodeDialog({ title, body, code, answered, onAnswer, waiting }: { title: string; body: React.ReactNode; code: string; answered?: boolean; onAnswer(ok: boolean): void; waiting: string }) {
  return (
    <div className="modal-back confirm-back">
      <div className="modal compact-modal pair-dialog" role="dialog" aria-label={title} data-pid="pair-code">
        <h2>{title}</h2>
        <p>{body}</p>
        <p className="pair-code" aria-label={code.split('').join(' ')}>{showCode(code)}</p>
        {answered ? <p className="muted">{waiting}</p> : <div className="modal-actions">
          <button onClick={() => onAnswer(false)}>They are different</button>
          <button className="primary" onClick={() => onAnswer(true)}>The codes match</button>
        </div>}
      </div>
    </div>
  )
}

// Over the page, wherever it is: a code to compare, or this browser's own pairing.
export function PairDialogs() {
  const st = useStore()
  const b = browserPairing()
  // This page is one that a machine trusts already, and something asks to pair with that machine.
  const h = machineList().find((m) => m.e2e?.host?.code)
  const local = st.machines[LOCAL]?.e2e?.guest
  if (h?.e2e?.host?.code) {
    const { code, guest, answered } = h.e2e.host
    return <CodeDialog key={code} title={`Pair with ${guest?.name ?? 'a browser'}?`} code={code} answered={answered} waiting={`Now click “The codes match” on ${guest?.name ?? 'the other one'} too.`}
      body={<><b>{guest?.name}</b> asks to pair with {nameOf(h.name)}. It must show this same code:</>}
      onAnswer={(ok) => void call(h.name, 'host-answer', { ok, code }).catch(() => {}).then(() => ok ? undefined : different())} />
  }
  const g = b ?? (local && !local.done ? local : null)
  if (g?.code && !g.done) return <CodeDialog key={g.code} title={b ? 'Pair this browser' : `Pair with ${labelOf(g.machine)}`} code={g.code} answered={g.answered} waiting={`Now click “The codes match” on the page for ${labelOf(g.machine)} too.`}
    body={<>The page for <b>{labelOf(g.machine)}</b> must show this same code:</>}
    onAnswer={(ok) => { if (b) answerPairing(ok); else void call(LOCAL, 'guest-answer', { ok, code: g.code }).catch(() => {}); if (!ok) different() }} />
  if (b) return <Wait g={b} />
  return null
}
const different = () => void confirmDialog({ title: 'No key was saved', body: 'Different codes mean that the two pages did not talk to each other directly. Another pairing at the same moment can cause this. If it happens again, somebody may be in between: do not pair, and check who can use your hub.', action: 'OK', cancel: 'Close' })

function Wait({ g }: { g: { machine: string; problem?: string; done?: boolean } }) {
  useEscape(() => cancelPairing())
  return (
    <div className="modal-back confirm-back">
      <div className="modal compact-modal pair-dialog" role="dialog" aria-label="Pair this browser" data-pid="pair-wait">
        <h2>{g.done ? 'This browser is paired' : 'Pair this browser'}</h2>
        {g.done ? <p>Its connection to <b>{labelOf(g.machine)}</b> is encrypted now. Your other machines hear about this browser from {labelOf(g.machine)}.</p>
          : <>
            <p>On a page that you trust already for <b>{labelOf(g.machine)}</b>:</p>
            <ol><li>Open Settings → Remote access.</li><li>Click <b>Pair a browser or machine</b>.</li></ol>
            <p className="muted">That page is Codinger on {labelOf(g.machine)} itself, or a browser that is paired. This page waits for it.</p>
          </>}
        {g.problem && <p className="notice error">{g.problem}</p>}
        <div className="modal-actions"><button className={g.done ? 'primary' : ''} onClick={cancelPairing}>{g.done ? 'Close' : 'Cancel'}</button></div>
      </div>
    </div>
  )
}

// ---- the setting --------------------------------------------------------------------------

const EXPLAIN: Record<E2eLevel, string> = {
  off: 'The hub can read what passes through it. Its code does not store or log it.',
  enabled: 'The hub cannot read what goes to and from paired browsers and machines. Others still work, without encryption.',
  required: 'Only paired browsers and machines can connect. Without a paired browser, you can use this machine only on the machine itself.',
}

export function Encryption({ machine }: { machine: string }) {
  const st = useStore()
  const e = st.machines[machine]?.e2e
  const [err, setErr] = useState<string | null>(null)
  if (!e) return null
  const run = (what: string, body?: unknown) => { setErr(null); void call(machine, what, body).catch((x) => setErr(String(x?.message ?? x))) }
  const me = nameOf(machine)
  const others = knownMachines().filter((m) => m.name !== e.name)
  const isPaired = (n: string) => e.devices.some((d) => d.kind === 'machine' && d.name === n)
  const pick = async (l: E2eLevel) => {
    if (l === e.level) return
    if (l === 'required') {
      const lose = others.filter((m) => !isPaired(m.name)).map((m) => m.label ?? m.name), browsers = e.devices.filter((d) => d.kind === 'web').length
      if (!await confirmDialog({ title: `Require encryption for everything on ${me}?`, action: 'Require it', danger: !browsers,
        body: `${browsers ? `${browsers === 1 ? '1 browser is' : `${browsers} browsers are`} paired. All other browsers lose access to ${me}` : `No browser is paired, so you can use ${me} only on the machine itself`}${lose.length ? `, and so ${lose.length === 1 ? 'does' : 'do'} ${lose.join(', ')}` : ''}. You can change this on ${me}, or in a paired browser.` })) return
    }
    if (l === 'off' && e.devices.length && !await confirmDialog({ title: `Turn encryption off on ${me}?`, body: 'The hub can then read what passes through it. The list of paired browsers and machines stays. What is marked “encrypted only” does not show through the hub until you turn encryption on again.', action: 'Turn off', danger: true })) return
    run('level', { level: l })
  }
  const remove = async (d: Device) => { if (await confirmDialog({ title: `Remove ${d.name}?`, body: `Its encrypted connections close now, and your other machines hear it. ${e.level === 'required' ? 'It cannot connect' : 'It can still connect without encryption when you are signed in there'} until you pair it again.`, action: 'Remove', danger: true })) run('remove', { pub: d.pub }) }
  const day = (t?: number) => t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'not yet'
  return (
    <div className="encryption" data-pid={`encryption-${machine || 'local'}`}>
      <p className="remote-others">End-to-end encryption{machine ? ` on ${me}` : ''}</p>
      <div className="seg" role="radiogroup" aria-label="End-to-end encryption">
        {LEVELS.map((l) => <button key={l.value} role="radio" aria-checked={e.level === l.value} className={e.level === l.value ? 'on' : ''} data-pid={`level-${l.value}`} onClick={() => void pick(l.value)}>{l.label}</button>)}
      </div>
      <p className="muted">{EXPLAIN[e.level]}</p>
      {e.level !== 'off' && <>
        {e.devices.length > 0 && <ul className="paired">
          {e.devices.map((d) => <li key={d.pub}>
            <LockedIcon size={13} />
            <span className="paired-name">{d.kind === 'machine' ? labelOf(d.name) : d.name}</span>
            <span className="muted">{d.kind === 'machine' ? 'Machine' : 'Browser'} · last used {day(d.seen)}{d.via ? ` · from ${labelOf(d.via)}` : ''}</span>
            <button className="link" onClick={() => void remove(d)}>Remove</button>
          </li>)}
        </ul>}
        {!e.devices.length && <p>No browser or machine is paired yet.</p>}
        {e.host ? <p className="pair-open"><span>Waiting for a browser or machine. In the new browser, click <b>Pair this browser</b>. It has until {new Date(e.host.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</span> <button onClick={() => run('host', { on: false })}>Stop</button></p>
          : <p><button className="primary" data-pid="pair-host" onClick={() => run('host', { on: true })}>Pair a browser or machine</button></p>}
        {e.host?.problem && <p className="notice error">{e.host.problem}</p>}
        {!machine && others.filter((m) => !isPaired(m.name)).map((m) => (
          <p key={m.name} className="pair-open"><span><b>{m.label ?? m.name}</b> is not paired with {me}.{e.guest?.machine === m.name && !e.guest.done ? <> On the page for {m.label ?? m.name}, open Settings → Remote access and click <b>Pair a browser or machine</b>.</> : null}</span>
            {e.guest?.machine === m.name && !e.guest.done && !e.guest.problem ? <button onClick={() => run('guest-cancel')}>Stop</button> : <button onClick={() => run('guest', { machine: m.name })}>Pair</button>}</p>
        ))}
        {e.guest?.problem && <p className="notice error">{e.guest.problem}</p>}
      </>}
      {err && <p className="notice error">{err}</p>}
    </div>
  )
}

// On the hub's page, under each machine: this browser's own state there.
export function BrowserEncryption({ machine }: { machine: string }) {
  const st = useStore()
  const m = st.machines[machine], l = lockOf(machine)
  if (!m) return null
  // Failed first: the settings that this page heard before are old then.
  if (l?.lock === 'failed') return <p className="pair-open"><span className="notice error">{l.problem}</span>
    {l.why === 'pair' || l.why === 'unknown' ? <button className="primary" data-pid={`pair-${machine}`} onClick={() => void pairWith(machine)}>{l.why === 'pair' ? 'Pair this browser' : 'Pair again'}</button>
      : <button data-pid={`again-${machine}`} onClick={() => goEncrypted(machine)}>Try again</button>}</p>
  if (m.e2e && m.e2eNote?.encrypted) return <Encryption machine={machine} />
  if (!paired(machine) && !m.e2eNote && l?.why !== 'pair') return m.loaded ? <p className="muted">Not encrypted: update Codinger there to use end-to-end encryption.</p> : null
  if (m.e2eNote?.level === 'off') return <p className="muted">End-to-end encryption is off. Turn it on in the Codinger on that machine.</p>
  return <p className="pair-open"><span>{paired(machine) ? 'This browser is paired, but this connection is not encrypted.' : 'This browser is not paired with it.'}</span>
    {paired(machine) ? <button onClick={() => goEncrypted(machine)}>Use encryption</button> : <button className="primary" data-pid={`pair-${machine}`} onClick={() => void pairWith(machine)}>Pair this browser</button>}</p>
}
