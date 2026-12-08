// Move an artifact to another workspace. An artifact is in the workspaces of the sessions that
// changed it (server/artifacts.ts), so a move of the artifact moves those sessions. A right click
// on an artifact in the list (a long press on a phone) opens a menu of workspaces; the dialog then
// lists the sessions, each with a checkbox, and the other artifacts that go with them.
import { useRef, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts.ts'
import type { SessionMeta } from '../../../shared/types.ts'
import type { Workspace } from '../../../shared/workspaces.ts'
import { here, machineOf, moveToWorkspace, useStore, workspaces, wsOf } from '../store.ts'
import { useEscape } from '../escape.ts'
import { shortPath } from './DirPicker.tsx'
import { iconOf } from './Workspaces.tsx'
import { WsIcon } from './WorkspaceIcons.tsx'
import { CtxMenu, type MenuAt, type MenuItem } from './Sidebar.tsx'
import { ArchiveBoxIcon, ArchiveRestoreIcon } from './Icons.tsx'

// The sessions an artifact is in the workspaces of: those that changed it, or, if none did (a
// script wrote it), those that showed it. Only the sessions this page knows.
export function sessionsOf(a: Artifact, list: SessionMeta[]): SessionMeta[] {
  const all = [...(a.created ? [a.created] : []), ...a.edits]
  const changed = all.filter((t) => !t.show)
  const ids = [...new Set((changed.length ? changed : all).map((t) => here(t.sid)))]
  return ids.map((id) => list.find((s) => s.id === id)).filter((s): s is SessionMeta => !!s)
}

// The sessions that go along when s moves: those it started that are in its workspace, and theirs
// (server/index.ts: toWorkspace).
function startedBy(s: SessionMeta, list: SessionMeta[]): SessionMeta[] {
  const from = wsOf(s), out: SessionMeta[] = []
  const walk = (p: SessionMeta) => { for (const c of list) if (c.parentId === p.id && wsOf(c) === from && !out.includes(c)) { out.push(c); walk(c) } }
  walk(s)
  return out
}

const nameOf = (id: string) => workspaces().find((w) => w.id === id)?.name ?? id

// The right click (or long press) on an artifact in the list: the menu, then the dialog.
// archive: archives the artifact, or takes it out of the archive (the menu's first item).
export function useArtifactMove(archive?: (a: Artifact, on: boolean) => void) {
  const st = useStore()
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [move, setMove] = useState<{ a: Artifact; to: Workspace } | null>(null)
  const open = (a: Artifact, x: number, y: number) => {
    const mine = sessionsOf(a, st.sessions)
    const to = workspaces().filter((w) => mine.some((s) => wsOf(s) !== w.id))
    const moves: MenuItem[] = mine.length
      ? [{ head: 'Move to workspace' }, ...to.map((w) => ({ label: w.name, icon: <WsIcon name={iconOf(w)} size={14} />, run: () => setMove({ a, to: w }) }))]
      : [{ head: 'No session to move' }]
    setMenu({ x, y, items: archive
      ? [a.archived ? { label: 'Restore', icon: <ArchiveRestoreIcon size={14} />, run: () => archive(a, false) } : { label: 'Archive', icon: <ArchiveBoxIcon size={14} />, run: () => archive(a, true) }, 'line', ...moves]
      : moves })
  }
  // A finger that holds still on a row for half a second opens the menu; the click after it does nothing.
  const press = useRef<{ timer: number; x: number; y: number } | null>(null)
  const fired = useRef(false)
  const stop = () => { if (press.current) clearTimeout(press.current.timer); press.current = null }
  const rowProps = (a: Artifact) => ({
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); if (!menu) open(a, e.clientX, e.clientY) },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return
      stop(); fired.current = false
      const { clientX: x, clientY: y } = e
      press.current = { x, y, timer: window.setTimeout(() => { press.current = null; fired.current = true; open(a, x, y) }, 500) }
    },
    onPointerMove: (e: React.PointerEvent) => { const p = press.current; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) stop() },
    onPointerUp: stop,
    onPointerCancel: stop,
    onClickCapture: (e: React.MouseEvent) => { if (fired.current) { fired.current = false; e.stopPropagation(); e.preventDefault() } },
  })
  const ui = <>
    {menu && <CtxMenu at={menu} onClose={() => setMenu(null)} />}
    {move && <MoveDialog a={move.a} to={move.to} onClose={() => setMove(null)} />}
  </>
  return { rowProps, ui }
}

function MoveDialog({ a, to, onClose }: { a: Artifact; to: Workspace; onClose(): void }) {
  const st = useStore()
  useEscape(onClose)
  const rows = sessionsOf(a, st.sessions).filter((s) => wsOf(s) !== to.id)
  const [off, setOff] = useState<Set<string>>(new Set())
  const picked = rows.filter((s) => !off.has(s.id))
  const toggle = (id: string) => { const next = new Set(off); if (next.has(id)) next.delete(id); else next.add(id); setOff(next) }
  // Every session that moves: the ones you picked and the ones they started.
  const moving = new Set(picked.flatMap((s) => [s, ...startedBy(s, st.sessions)]).map((s) => s.id))
  // Where an artifact is after the move.
  const after = (x: Artifact) => [...new Set(sessionsOf(x, st.sessions).map((s) => moving.has(s.id) ? to.id : wsOf(s)))]
  const stays = after(a).filter((w) => w !== to.id)
  const others = st.artifacts.filter((x) => x.name !== a.name && sessionsOf(x, st.sessions).some((s) => moving.has(s.id) && wsOf(s) !== to.id))
  const go = () => { for (const s of picked) moveToWorkspace(s, to.id); onClose() }
  const n = moving.size
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal move-modal" data-pid="artifact-move">
        <h2>Move “{a.title}” to {to.name}</h2>
        <p className="muted small">An artifact is in the workspaces of the sessions that changed it. This moves those sessions. Clear a session to keep it where it is.</p>
        <div className="move-list">
          {rows.map((s) => {
            const kids = startedBy(s, st.sessions).length
            return (
              <label key={s.id} className="move-row">
                <input type="checkbox" checked={!off.has(s.id)} onChange={() => toggle(s.id)} />
                <span className="move-text">
                  <span className="move-title">{s.title || 'Untitled session'}</span>
                  <span className="muted small">
                    {shortPath(s.cwd, machineOf(s.id))} · in {nameOf(wsOf(s))}{s.archived ? ' · archived' : ''}
                    {kids > 0 && ` · with ${kids} ${kids === 1 ? 'session' : 'sessions'} it started`}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
        {stays.length > 0 && <p className="muted small">“{a.title}” also stays in {stays.map(nameOf).join(' and ')}.</p>}
        {others.length > 0 && (
          <div className="move-others">
            <div className="muted small">These artifacts go to {to.name} too:</div>
            <ul>
              {others.map((x) => {
                const rest = after(x).filter((w) => w !== to.id)
                return <li key={x.name}>{x.title}{rest.length > 0 && <span className="muted"> (also stays in {rest.map(nameOf).join(' and ')})</span>}</li>
              })}
            </ul>
          </div>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!picked.length} onClick={go}>Move {n} {n === 1 ? 'session' : 'sessions'}</button>
        </div>
      </div>
    </div>
  )
}
