// Workspaces (shared/workspaces.ts): the selector at the top of the sidebar, its Manage
// dialog, and the places a session or a group can be sent to another workspace from: a menu
// item, or a drag of it onto the selector and then onto a workspace's name in its list.

import { useEffect, useRef, useState } from 'react'
import type { SessionGroup, SessionMeta } from '../../../shared/types.ts'
import { LESSONS, MAIN, workspaceIn, type Workspace } from '../../../shared/workspaces.ts'
import { IconPicker, WsIcon } from './WorkspaceIcons.tsx'
import { ALL, ALL_WS, changed, latestIn, currentWorkspace, groupToWorkspace, labelOf, machineOf, machineShown, moveToWorkspace, saveWorkspaces, state, useStore, workspaceReach, workspaces, wsOf } from '../store.ts'
import { NEEDS_YOU } from '../favicon.tsx'
import { useEscape } from '../escape.ts'
import { pressMenu, pressedClick } from '../pressMenu.ts'
import { ChevronIcon, GearIcon, PencilIcon, TrashIcon, XIcon } from './Icons.tsx'
import { Select } from './Select.tsx'

// The sessions in a workspace that wait on you, as the tab's icon counts them: only those of the
// machines the sidebar shows in that workspace (store.ts: machineShown).
function needs(sessions: SessionMeta[], ws: string) {
  return sessions.filter((s) => s.kind === 'worker' && !s.archived && (ws === ALL || wsOf(s) === ws) && machineShown(machineOf(s.id), ws) && (NEEDS_YOU.includes(s.status) || s.status === 'error' || !!s.pendingCritical)).length
}

export function switchWorkspace(id: string) {
  state.workspace = id
  // The open session stays open if it is in that workspace; the Artifacts page stays.
  const sel = state.sessions.find((s) => s.id === state.selected)
  if (sel && id !== ALL && wsOf(sel) !== id) state.selected = latestIn(id)
  changed()
}

// ---- drag onto a workspace ----------------------------------------------------------
// A session or a group you drag (Sidebar.tsx) opens the selector's list when it comes over the selector;
// the name under the pointer shows the drop outline, and letting go there sends it.
let dragOpen = false
let dragOver: string | null = null
const inside = (el: Element | null, x: number, y: number) => {
  const r = el?.getBoundingClientRect()
  return !!r && x >= r.left && x <= r.right && y >= r.top && y < r.bottom
}
// The workspace under the pointer, for a session or a group in `from`; null if none (or its own).
export function workspaceAt(x: number, y: number, from: string): string | null {
  if (workspaces().length < 2) return null
  const button = document.querySelector('.ws-select > .ws-button')
  const list = document.querySelector('.ws-select > .ws-menu')
  let over: string | null = null
  if (inside(list, x, y)) {
    const item = [...document.querySelectorAll<HTMLElement>('.ws-menu [data-ws-drop]')].find((el) => inside(el, x, y))
    over = item?.dataset.wsDrop ?? null
    if (over === from) over = null
  }
  // Once open, the list stays open while the pointer is anywhere from the button to the list's
  // bottom, so the gap between them does not close it.
  const b = button?.getBoundingClientRect(), l = list?.getBoundingClientRect()
  const span = !!b && !!l && x >= Math.min(b.left, l.left) && x <= Math.max(b.right, l.right) && y >= b.top && y < l.bottom
  const open = dragOpen ? span || inside(button, x, y) || over != null : inside(button, x, y)
  if (open !== dragOpen || over !== dragOver) { dragOpen = open; dragOver = over; changed() }
  return over
}
// True while a drag has the selector's list open.
export const workspaceDragOpen = () => dragOpen
export function workspaceDragEnd() {
  if (!dragOpen && !dragOver) return
  dragOpen = false; dragOver = null
  changed()
}

// "Send to workspace" items for a session's menus: the other workspaces, each with its icon.
type SendItem = { label: string; icon: React.ReactNode; run(): void }
const sendItem = (w: Workspace, run: () => void): SendItem => ({ label: w.name, icon: <WsIcon name={iconOf(w)} size={14} />, run })
export function sendItems(s: SessionMeta): SendItem[] {
  const ws = wsOf(s)
  return workspaces().filter((w) => w.id !== ws).map((w) => sendItem(w, () => moveToWorkspace(s, w.id)))
}

// The same for a group of the workspace on view: the group goes with all its sessions.
export function sendGroupItems(machine: string, g: SessionGroup): SendItem[] {
  const ws = workspaceIn(g.workspace, workspaces())
  return workspaces().filter((w) => w.id !== ws).map((w) => sendItem(w, () => groupToWorkspace(machine, g.id, w.id)))
}

// ---- the selector -------------------------------------------------------------------

// A workspace's icon: the one you chose, else one for main and Lessons, else layers.
export const iconOf = (w: Workspace) => w.icon ?? (w.id === MAIN ? 'house' : w.id === LESSONS ? 'graduation-cap' : 'layers')

export function WorkspaceSelect() {
  const st = useStore()
  const [open, setOpen] = useState(false)
  const [manage, setManage] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [open])
  const list = workspaces()
  const cur = currentWorkspace()
  // All of them at once, when there are two or more. You cannot drop a session on it.
  const all = list.length > 1 ? [ALL_WS] : []
  const shown = open || dragOpen
  // Press, drag onto a workspace and release to pick it (pressMenu.ts); a click opens the list.
  const pressed = useRef(false)
  const press = (e: React.PointerEvent) => {
    if (open) return
    pressMenu(e, { box: box.current, button: '.ws-button', pressed, open: () => setOpen(true), close: () => setOpen(false) })
  }
  return (
    <div className="ws-select" ref={box}>
      <button className={`ws-button${shown ? ' on' : ''}`} data-pid="workspace-select" aria-haspopup="listbox" aria-expanded={shown} onPointerDown={press} onClick={() => { if (!pressedClick(pressed)) setOpen(!open) }}>
        <WsIcon name={iconOf(cur)} size={15} />
        {/* As wide as the longest name: every name is in the same place, and only the current one shows. */}
        <span className="ws-name">{[...all, ...list].map((w) => <span key={w.id} className={w.id === cur.id ? '' : 'ws-name-sizer'} aria-hidden={w.id !== cur.id || undefined}>{w.name}</span>)}</span>
        <ChevronIcon size={11} className="ws-chevron" />
      </button>
      {shown && (
        <div className="menu ws-menu" role="listbox">
          {[...(dragOpen ? [] : all), ...list].map((w) => {
            const n = needs(st.sessions, w.id)
            return (
              <button key={w.id} role="option" aria-selected={w.id === cur.id} data-ws-drop={w.id === ALL ? undefined : w.id} className={`${w.id === cur.id ? 'on' : ''}${dragOver === w.id ? ' drop' : ''}`}
                onClick={() => { setOpen(false); switchWorkspace(w.id) }}>
                <WsIcon name={iconOf(w)} size={15} />
                <span className="ws-item-name">{w.name}</span>
                {n > 0 && <span className="need-badge">{Math.min(n, 99)}</span>}
              </button>
            )
          })}
          {!dragOpen && <>
            <hr />
            <button className="ws-manage" data-pid="workspace-manage" onClick={() => { setOpen(false); setManage(true) }}>
              <span className="ws-item-name">Manage workspaces</span><GearIcon size={13} />
            </button>
          </>}
        </div>
      )}
      {manage && <WorkspacesDialog onClose={() => setManage(false)} />}
    </div>
  )
}

// ---- the field in a form ------------------------------------------------------------
// The workspace of a new session (NewSession): a button that looks like the form's other
// fields and opens the list of workspaces, each with its icon. Arrows move in the list,
// Enter or Space picks, Esc closes the list and not the dialog.

export function WorkspaceField({ value, onChange }: { value: string; onChange(id: string): void }) {
  const [open, setOpen] = useState(false)
  const [hot, setHot] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const list = workspaces()
  const cur = list.find((w) => w.id === value) ?? list[0]
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [open])
  const show = () => { setHot(Math.max(0, list.findIndex((w) => w.id === cur.id))); setOpen(true) }
  const pick = (w: Workspace) => { onChange(w.id); setOpen(false) }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) show()
      else setHot((h) => Math.min(list.length - 1, Math.max(0, h + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if ((e.key === 'Enter' || e.key === ' ') && open) { e.preventDefault(); pick(list[hot]) }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false) }
    else if (e.key === 'Tab') setOpen(false)
  }
  return (
    <div className="ws-field" ref={box}>
      <button type="button" className={`ws-field-button${open ? ' on' : ''}`} data-pid="new-session-workspace" aria-haspopup="listbox" aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={key}>
        <WsIcon name={iconOf(cur)} size={15} />
        <span className="ws-item-name">{cur.name}</span>
        <ChevronIcon size={11} className="ws-chevron" />
      </button>
      {open && (
        <div className="menu ws-menu ws-field-menu" role="listbox">
          {list.map((w, i) => (
            <button type="button" key={w.id} role="option" aria-selected={w.id === cur.id} className={`${w.id === cur.id ? 'on' : ''}${i === hot ? ' hot' : ''}`}
              onMouseEnter={() => setHot(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(w)}>
              <WsIcon name={iconOf(w)} size={15} />
              <span className="ws-item-name">{w.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---- the Manage dialog --------------------------------------------------------------
// Add a workspace, rename one, give it an icon, drag one up or down by its handle, or remove
// one (not main): its sessions, groups and artifacts go to the workspace you pick. Each change
// goes to all your machines at once.

const newId = () => Math.random().toString(36).slice(2, 10)

function WorkspacesDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose)
  const st = useStore()
  const list = workspaces()
  const [naming, setNaming] = useState<string | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  // A workspace you asked to remove, and where its sessions go.
  const [removing, setRemoving] = useState<{ id: string; to: string } | null>(null)
  const [drag, setDrag] = useState<{ id: string; dy: number; to: number } | null>(null)
  const rows = useRef<HTMLDivElement>(null)
  const save = saveWorkspaces
  const add = () => {
    const w = { id: newId(), name: 'New workspace' }
    save([...list, w])
    setNaming(w.id)
  }
  const rename = (w: Workspace, name: string) => {
    setNaming(null)
    if (name.trim() && name.trim() !== w.name) save(list.map((x) => x.id === w.id ? { ...x, name: name.trim() } : x))
  }
  const setIcon = (w: Workspace, icon: string) => { setPicking(null); save(list.map((x) => x.id === w.id ? { ...x, icon } : x)) }
  const count = (id: string) => st.sessions.filter((s) => s.kind === 'worker' && wsOf(s) === id).length
  // Before a workspace goes, you see what it does on your machines, and pick where its sessions go.
  const remove = (w: Workspace) => setRemoving({ id: w.id, to: MAIN })
  // Press the handle and move up or down: the row follows the pointer, and letting go puts it there.
  const grab = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    const els = [...(rows.current?.querySelectorAll<HTMLElement>('.ws-row') ?? [])]
    const from = list.findIndex((w) => w.id === id)
    const mids = els.map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })
    const y0 = e.clientY
    const slot = (y: number) => {
      const at = mids[from] + y - y0
      return mids.filter((m, k) => k !== from && m < at).length
    }
    const move = (ev: PointerEvent) => setDrag({ id, dy: ev.clientY - y0, to: slot(ev.clientY) })
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setDrag(null)
      const to = slot(ev.clientY)
      if (ev.type === 'pointerup' && to !== from) {
        const next = list.filter((w) => w.id !== id)
        next.splice(to, 0, list[from])
        save(next)
      }
    }
    setDrag({ id, dy: 0, to: from })
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  // While a row moves, the others slide aside to show where it goes.
  const height = rows.current?.querySelector<HTMLElement>('.ws-row')?.offsetHeight ?? 36
  const shiftOf = (i: number) => {
    if (!drag) return 0
    const from = list.findIndex((w) => w.id === drag.id)
    if (list[i].id === drag.id) return drag.dy
    if (i > from && i <= drag.to) return -height
    if (i < from && i >= drag.to) return height
    return 0
  }
  return (
    <div className="modal-back top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal ws-modal" data-pid="workspaces-dialog">
        <h2>Workspaces</h2>
        <p className="muted ws-help">Each workspace has its own sessions, groups and artifacts. All your machines show the same workspaces. You can rename "{list.find((x) => x.id === MAIN)?.name}", but you cannot remove it.</p>
        <div className="ws-rows" ref={rows}>
          {list.map((w, i) => {
            const n = st.sessions.filter((s) => s.kind === 'worker' && !s.archived && wsOf(s) === w.id).length
            const dy = shiftOf(i)
            const out = removing?.id === w.id ? removing : null
            return (
              <div key={w.id} className={`ws-row${drag?.id === w.id ? ' dragged' : drag ? ' sliding' : ''}${out ? ' removing' : ''}`} style={dy ? { transform: `translateY(${dy}px)` } : undefined}>
                <div className="ws-row-line">
                  <span className="ws-handle" role="button" aria-label={`Move ${w.name}`} onPointerDown={(e) => grab(e, w.id)}>⋮⋮</span>
                  <span className="ws-icon-wrap">
                    <button type="button" className={`icon-btn ws-icon-btn${picking === w.id ? ' on' : ''}`} aria-label={`Icon of ${w.name}`} data-pid="workspace-icon" onMouseDown={(e) => { if (picking === w.id) e.stopPropagation() }} onClick={() => setPicking(picking === w.id ? null : w.id)}><WsIcon name={iconOf(w)} size={16} /></button>
                    {picking === w.id && <IconPicker value={iconOf(w)} onPick={(name) => setIcon(w, name)} onClose={() => setPicking(null)} />}
                  </span>
                  {naming === w.id
                    ? <NameInput name={w.name} onDone={(name) => rename(w, name)} />
                    : <span className="ws-row-name" onDoubleClick={() => setNaming(w.id)}>{w.name}</span>}
                  <span className="muted ws-row-n">{n} {n === 1 ? 'session' : 'sessions'}</span>
                  {/* While you rename: an X in its place, which keeps the old name. It keeps the focus in
                      the field, so the field does not keep what you typed first. */}
                  {naming === w.id
                    ? <button type="button" className="icon-btn" aria-label="Cancel the rename" onMouseDown={(e) => e.preventDefault()} onClick={() => setNaming(null)}><XIcon size={13} /></button>
                    : <button type="button" className="icon-btn" aria-label={`Rename ${w.name}`} onClick={() => setNaming(w.id)}><PencilIcon size={13} /></button>}
                  {w.id !== MAIN
                    ? <button type="button" className="icon-btn" aria-label={`Remove ${w.name}`} onClick={() => remove(w)}><TrashIcon size={13} /></button>
                    : <span className="ws-row-pad" />}
                </div>
                {out && (
                  <div className="ws-remove">
                    <RemoveReach id={w.id} />
                    <span>Move its {count(w.id)} {count(w.id) === 1 ? 'session' : 'sessions'}, groups and artifacts to</span>
                    <Select value={out.to} pid="workspace-remove-to" label="Workspace" onChange={(to) => setRemoving({ ...out, to })}
                      options={list.filter((x) => x.id !== w.id).map((x) => ({ value: x.id, label: x.name }))} />
                    <span className="grow" />
                    <button type="button" onClick={() => setRemoving(null)}>Cancel</button>
                    <button type="button" className="danger" onClick={() => { setRemoving(null); save(list.filter((x) => x.id !== w.id), { [w.id]: out.to }) }}>Remove</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <div className="modal-actions">
          <button type="button" data-pid="workspace-add" onClick={add}>+ Add workspace</button>
          <span style={{ flex: 1 }} />
          <button type="button" className="primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}

// A name as you type it: Enter or a click elsewhere keeps it, Escape does not.
function NameInput({ name, onDone }: { name: string; onDone(name: string): void }) {
  const [v, setV] = useState(name)
  const done = useRef(false)
  const finish = (x: string) => { if (!done.current) { done.current = true; onDone(x) } }
  return <input className="ws-input" autoFocus value={v} onFocus={(e) => e.target.select()} onChange={(e) => setV(e.target.value)}
    onBlur={() => finish(v)} onKeyDown={(e) => { if (e.key === 'Enter') finish(v); if (e.key === 'Escape') { e.preventDefault(); finish(name) } }} />
}

// What a removal does on your machines: those this page reaches now, with their sessions there,
// and those that get it later (not connected, or not sharing everything with this page).
function RemoveReach({ id }: { id: string }) {
  const st = useStore()
  const { reached, missed } = workspaceReach()
  const n = (m: string) => st.sessions.filter((s) => s.kind === 'worker' && machineOf(s.id) === m && wsOf(s) === id).length
  // This machine's page names this machine by its display name, as the sidebar does.
  const label = (m: string) => m ? labelOf(m) : st.self ? labelOf(st.self) : 'this machine'
  const names = (l: string[]) => l.map(label).join(', ')
  const sessions = (m: string) => `${n(m)} ${n(m) === 1 ? 'session' : 'sessions'}`
  return (
    <p className="ws-reach" data-pid="workspace-remove-reach">
      {reached.length === 1 ? <>This removes it from {label(reached[0].name)}.</>
        : <>This removes it from {reached.length} machines: {reached.map((m) => `${label(m.name)} (${sessions(m.name)})`).join(', ')}.</>}
      {missed.length > 0 && <> {names(missed)} {missed.length === 1 ? 'gets' : 'get'} the removal later, from a page that can change {missed.length === 1 ? 'it' : 'them'}.</>}
    </p>
  )
}
