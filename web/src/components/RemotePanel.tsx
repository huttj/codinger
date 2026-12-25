// Settings → Remote access. On a machine: connect it to the hub (web.codinger.app, or a hub of
// your own: remote/README.md; you approve its code there), turn remote access off and on, or
// disconnect it. On the hub: who is signed in, and signing out.
// Both list your machines, each with a Remove (a machine can rename or remove only itself; the
// web, any machine). On a machine: what it shares with your other machines and with the web (Sharing).

import { useEffect, useState } from 'react'
import { DEFAULT_SHARING, WEB, type Grant, type Level, type Sharing } from '../../../shared/sharing.ts'
import { DEFAULT_HUB, DEFAULT_HUB_ALT, hubHost, isDefaultHub } from '../../../shared/hub.ts'
import { api, hubLabel, knownMachines, LOCAL, refreshMachines, useStore, workspaces } from '../store.ts'
import { BrowserEncryption, Encryption } from './Encryption.tsx'
import { confirmDialog } from './ConfirmDialog.tsx'
import { WsIcon } from './WorkspaceIcons.tsx'
import { iconOf } from './Workspaces.tsx'
import { Select } from './Select.tsx'

export function RemotePanel() {
  const st = useStore()
  if (st.web) return (
    <div className="remote-panel">
      <p>Signed in to {hubLabel()} as <b>{st.email}</b>.</p>
      {knownMachines().map((m) => (
        <div key={m.name} className="remote-machine">
          <Names name={m.name} label={m.label} connected={m.connected} removable />
          <BrowserEncryption machine={m.name} />
        </div>
      ))}
      {!knownMachines().length && <p>No machines yet.</p>}
      <p className="muted">To add a machine, open Settings → Remote access in the Codinger on that machine.</p>
      <form method="post" action="/_remote/logout"><button>Sign out</button></form>
    </div>
  )
  return <MachinePanel />
}

function MachinePanel() {
  const st = useStore()
  const r = st.machines[LOCAL]?.remote
  const [name, setName] = useState(r?.name ?? '')
  const [hub, setHub] = useState(r?.hub ?? '')
  const [busy, setBusy] = useState(false)
  if (!r) return <p className="muted">Loading…</p>
  const others = knownMachines().filter((m) => m.name !== r.name)
  const call = (path: string, body?: unknown) => api(`/api/remote/${path}`, 'POST', body, LOCAL)

  const link = async () => {
    // Open the tab in the click, so the browser lets it open; it goes to the approval page once there is one.
    const tab = window.open('', '_blank')
    setBusy(true)
    try {
      const s = await call('link', { name: name.trim() || r.name, hub: hub.trim() || r.hub })
      if (s.linking && tab) tab.location.href = s.linking.url
      else tab?.close()
    } catch { tab?.close() } finally { setBusy(false) }
  }

  if (r.linking) return (
    <div className="remote-panel">
      <p>Approve this machine on {hubLabel()}. Check that the page shows this code:</p>
      <p className="remote-code">{r.linking.code}</p>
      <p><a href={r.linking.url} target="_blank" rel="noreferrer">Open the approval page</a> · <button className="link" onClick={() => void call('cancel')}>Cancel</button></p>
    </div>
  )

  if (!r.linked) return (
    <div className="remote-panel">
      <p>Connect this machine to <b>{hubLabel()}</b>. Then you can use its sessions from any browser where you are signed in, and from your other machines.</p>
      <label>Name of this machine <input value={name} onChange={(e) => setName(e.target.value)} placeholder={r.name} /></label>
      <label>Address of the hub <input value={hub} onChange={(e) => setHub(e.target.value)} placeholder={r.hub} /></label>
      {isDefaultHub(r.hub) && <p className="muted">Use <code>{DEFAULT_HUB_ALT}</code> if <code>{hubHost(DEFAULT_HUB)}</code> does not work on this network.</p>}
      {isDefaultHub(r.hub) && <p className="muted">To use a hub of your own, give its address here. <a href="https://github.com/huttj/codinger/blob/main/remote/README.md" target="_blank" rel="noreferrer">How to deploy a hub</a></p>}
      <p><button className="primary" disabled={busy} onClick={() => void link()}>{busy ? 'Starting…' : 'Connect this machine'}</button></p>
      <p className="muted">The machine makes the connection itself. It opens no port.</p>
    </div>
  )

  return (
    <div className="remote-panel">
      <label className="toggle"><input type="checkbox" checked={r.on} onChange={(e) => void call('on', { on: e.target.checked })} /> Remote access</label>
      <p>
        This machine{' '}
        {!r.on ? <span className="muted">is off: nobody can use it from the web or your other machines.</span>
          : r.connected ? <span>is connected to {r.hub.replace(/^https?:\/\//, '')}.</span>
          : <span className="muted">is connecting…</span>}
      </p>
      <Names name={r.name} label={r.label} connected={r.connected} />
      <HubAddress hub={r.hub} onSave={(h) => void call('hub', { hub: h })} />
      <p><button onClick={async () => { if (await confirmDialog({ title: `Disconnect ${r.label ?? r.name} from ${hubLabel()}?`, body: 'To connect it again, you approve it again.', action: 'Disconnect', danger: true })) void call('forget') }}>Disconnect this machine</button></p>
      {others.length > 0 && <>
        <p className="remote-others">Your other machines</p>
        {others.map((m) => (
          <div key={m.name} className="remote-machine">
            <Names name={m.name} label={m.label} connected={m.connected} fixed />
          </div>
        ))}
      </>}
      <Encryption machine={LOCAL} />
      <SharingPanel self={r.label ?? r.name} name={r.name} />
      {/* server/remotemail.ts: "Allow for all sessions" on a held message turns this on. */}
      <label className="toggle" data-pid="remote-mail-all"><input type="checkbox" checked={st.machines[LOCAL]?.settings.remoteMailAll === true} onChange={(e) => void api('/api/settings', 'PUT', { remoteMailAll: e.target.checked }, LOCAL)} /> Agents here send messages to your other machines without asking</label>
      <p className="muted">When it is off, a message to a machine that does not let this one write there waits for your OK in the session that sends it.</p>
    </div>
  )
}

// Where a connected machine reaches the hub. A change to another address of the same hub needs no new
// approval; the maintainer's hub has two (shared/hub.ts), and the links give them.
function HubAddress({ hub, onSave }: { hub: string; onSave(h: string): void }) {
  const [edit, setEdit] = useState<string | null>(null)
  if (edit == null) return <p className="muted">Through <code>{hub.replace(/^https:\/\//, '')}</code> · <button className="link" onClick={() => setEdit(hub)}>Change</button></p>
  return (
    <form className="remote-hub" onSubmit={(e) => { e.preventDefault(); onSave(edit); setEdit(null) }}>
      <label>Address of the hub <input value={edit} autoFocus onChange={(e) => setEdit(e.target.value)} /></label>
      {isDefaultHub(hub) && <p className="muted">
        <button type="button" className="link" onClick={() => setEdit(DEFAULT_HUB)}>{hubHost(DEFAULT_HUB)}</button> · <button type="button" className="link" onClick={() => setEdit(DEFAULT_HUB_ALT)}>{hubHost(DEFAULT_HUB_ALT)}</button>
      </p>}
      <p><button type="submit" className="primary">Save</button> <button type="button" onClick={() => setEdit(null)}>Cancel</button></p>
    </form>
  )
}

// A machine's display name (what the sidebar shows) and its name (its id in addresses), each with a Rename.
// removable: a Remove too, which deletes the machine and its token on the hub.
// fixed: another machine, seen from this one: only the web or that machine can change it.
function Names({ name, label, connected, removable, fixed }: { name: string; label?: string; connected: boolean; removable?: boolean; fixed?: boolean }) {
  const st = useStore()
  const [edit, setEdit] = useState<'label' | 'rename' | null>(null)
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const open = (what: 'label' | 'rename') => { setEdit(what); setValue(what === 'label' ? label ?? name : name); setErr(null) }
  const save = async () => {
    const body = edit === 'label' ? { label: value } : { name: value.trim().toLowerCase() }
    const path = `/machines/${name}/${edit}`
    try {
      if (st.web) {
        const r = await fetch(`/_remote${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `${r.status}`)
      } else await api(`/api/remote${path}`, 'POST', body, LOCAL)
      setEdit(null)
      void refreshMachines()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) }
  }
  const remove = async () => {
    if (!await confirmDialog({ title: `Remove ${label ?? name} from ${hubLabel()}?`, body: 'It disconnects at once. To connect it again, open Settings → Remote access on that machine and approve it again.', action: 'Remove', danger: true })) return
    setErr(null)
    try {
      const path = `/machines/${name}`
      if (st.web) {
        const r = await fetch(`/_remote${path}`, { method: 'DELETE' })
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `${r.status}`)
      } else await api(`/api/remote${path}`, 'DELETE', undefined, LOCAL)
      void refreshMachines()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) }
  }
  if (edit) return (
    <form className="remote-names" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <label>{edit === 'label' ? 'Display name' : 'Machine name (lower-case letters, digits and dashes)'} <input value={value} autoFocus onChange={(e) => setValue(e.target.value)} /></label>
      {edit === 'rename' && <p className="muted">The name is in the addresses of its sessions. Browsers lose unsent drafts in that machine's sessions.</p>}
      {err && <p className="notice error">{err}</p>}
      <p><button type="submit" className="primary">Save</button> <button type="button" onClick={() => setEdit(null)}>Cancel</button></p>
    </form>
  )
  return (<>
    <p className="remote-names">
      <b>{label ?? name}</b>{!connected && <span className="muted"> · not connected</span>}
      <br />{fixed ? <span className="muted">Name <code>{name}</code> · rename or remove it at {hubLabel()} or on that machine</span> : <span className="muted">Name <code>{name}</code> · <button className="link" onClick={() => open('label')}>Change display name</button> · <button className="link" onClick={() => open('rename')}>Rename</button>{removable && <> · <button className="link" onClick={() => void remove()}>Remove</button></>}</span>}
    </p>
    {err && <p className="notice error">{err}</p>}
  </>)
}

// What this machine shares, and with whom (shared/sharing.ts). Only this machine's own page can
// change it: the server refuses the change from a caller through the hub.
function SharingPanel({ self, name }: { self: string; name: string }) {
  useStore()
  const [s, setS] = useState<Sharing | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { void api('/api/remote/sharing', 'GET', undefined, LOCAL).then(setS).catch((e) => setErr(String(e?.message ?? e))) }, [])
  if (!s) return err ? <p className="notice error">{err}</p> : null
  const save = (next: Sharing) => {
    setS(next)
    setErr(null)
    api('/api/remote/sharing', 'PUT', next, LOCAL).then(setS).catch((e) => setErr(String(e?.message ?? e)))
  }
  const list = workspaces()
  const others = knownMachines().filter((m) => m.name !== name)
  // The callers, each with its key: the web first, then your other machines. A hub from before
  // December 2026 gives machines no id, so they cannot have a line of their own yet.
  const callers = [{ key: WEB, label: `Browsers at ${hubLabel()}` }, ...others.flatMap((m) => m.id ? [{ key: m.id, label: m.label ?? m.name }] : [])]
  // From "everything" to a choice for each caller: each starts with everything, so nothing changes until you lower it.
  const custom = () => save({ mode: 'custom', callers: s.mode === 'all' ? Object.fromEntries(callers.map((c) => [c.key, { ws: Object.fromEntries(list.map((w) => [w.id, 'write' as Level])), manage: true }])) : s.callers ?? {} })
  const grant = (key: string): Grant => s.callers?.[key] ?? {}
  const setGrant = (key: string, g: Grant) => save({ ...s, callers: { ...s.callers, [key]: g } })
  const setLevel = (key: string, ws: string, l: Level | '') => {
    const g = grant(key), next = { ...g.ws }
    if (l) next[ws] = l; else delete next[ws]
    setGrant(key, { ...g, ws: next })
  }
  return (
    <div className="sharing">
      <p className="remote-others">Sharing</p>
      <p className="muted">What your other machines and your browsers at {hubLabel()} can see and do on {self}. Only {self} can change this.</p>
      <label className="toggle"><input type="radio" name="sharing" checked={s.mode === 'none'} onChange={() => save({ mode: 'none' })} /> Share nothing</label>
      <label className="toggle"><input type="radio" name="sharing" checked={s.mode === 'all'} onChange={() => save(DEFAULT_SHARING)} /> Share everything with everyone, and let them manage {self}</label>
      <label className="toggle"><input type="radio" name="sharing" checked={s.mode === 'custom'} onChange={custom} /> Choose for each machine</label>
      {s.mode === 'custom' && callers.map((c) => (
        <div key={c.key} className="sharing-caller" data-pid={`sharing-${c.key}`}>
          <b>{c.label}</b>
          {list.map((w) => (
            <label key={w.id} className="sharing-ws">
              <span className="sharing-ws-name"><WsIcon name={iconOf(w)} size={14} />{w.name}</span>
              <Select<Level | ''> value={grant(c.key).ws?.[w.id] ?? ''} onChange={(l) => setLevel(c.key, w.id, l)}
                options={[{ value: '', label: 'Nothing' }, { value: 'read', label: 'Read' }, { value: 'write', label: 'Read and write' }]} />
            </label>
          ))}
          <label className="toggle"><input type="checkbox" checked={!!grant(c.key).manage} onChange={(e) => setGrant(c.key, { ...grant(c.key), manage: e.target.checked })} /> Manage {self}: settings, restart, update, AGENTS.md, MCP servers</label>
        </div>
      ))}
      {s.mode === 'custom' && <p className="muted">Read: it sees the sessions and their files, and changes nothing. Read and write: it can also use the sessions. An agent can run any command as you, so give write only to a machine that you trust as much as {self}. A machine that you connect later gets nothing until you choose.</p>}
      {err && <p className="notice error">{err}</p>}
    </div>
  )
}
