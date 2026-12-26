// Move an artifact to another workspace. An artifact is in the workspace of the session that made it
// (server/artifacts.ts), so a move of the artifact moves that session. A right click on an artifact
// in the list (a long press on a phone) opens a menu of workspaces; the dialog then names the
// session, and the other artifacts that go with it.
import { useRef, useState } from 'react'
import { makerOf, type Artifact } from '../../../shared/artifacts.ts'
import type { SessionMeta } from '../../../shared/types.ts'
import type { Workspace } from '../../../shared/workspaces.ts'
import { machineOf, moveToWorkspace, useStore, workspaces, wsOf } from '../store.ts'
import { useEscape } from '../escape.ts'
import { shortPath } from './DirPicker.tsx'
import { iconOf } from './Workspaces.tsx'
import { WsIcon } from './WorkspaceIcons.tsx'
import { CtxMenu, type MenuAt, type MenuItem } from './Sidebar.tsx'

// The sessions that changed an artifact, or, if none did (a script wrote it), those that showed it.
// Only the sessions this page knows.
export function sessionsOf(a: Artifact, list: SessionMeta[]): SessionMeta[] {
  const all = [...(a.created ? [a.created] : []), ...a.edits]
  const changed = all.filter((t) => !t.show)
  const ids = [...new Set((changed.length ? changed : all).map((t) => t.sid))]
  return ids.map((id) => list.find((s) => s.id === id)).filter((s): s is SessionMeta => !!s)
}

// The session that made it, whose workspace it is in, if this page knows it.
const makerIn = (a: Artifact, list: SessionMeta[]) => { const t = makerOf(a); return t && list.find((s) => s.id === t.sid) }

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
// first: the items before the moves (rename, archive), for the artifact clicked.
export function useArtifactMove(first?: (a: Artifact) => MenuItem[]) {
  const st = useStore()
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [move, setMove] = useState<{ a: Artifact; to: Workspace } | null>(null)
  const open = (a: Artifact, x: number, y: number) => {
    const maker = makerIn(a, st.sessions)
    const to = workspaces().filter((w) => maker && wsOf(maker) !== w.id)
    const moves: MenuItem[] = maker
      ? [{ head: 'Move to workspace' }, ...to.map((w) => ({ label: w.name, icon: <WsIcon name={iconOf(w)} size={14} />, run: () => setMove({ a, to: w }) }))]
      : [{ head: 'No session to move' }]
    setMenu({ x, y, items: first ? [...first(a), 'line', ...moves] : moves })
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
  const s = makerIn(a, st.sessions)
  // Every session that moves: the one that made it, and the ones that one started.
  const kids = s ? startedBy(s, st.sessions).length : 0
  const moving = new Set(s ? [s, ...startedBy(s, st.sessions)].map((x) => x.id) : [])
  const others = st.artifacts.filter((x) => { const m = makerIn(x, st.sessions); return x.name !== a.name && !!m && moving.has(m.id) && wsOf(m) !== to.id })
  const go = () => { if (s) moveToWorkspace(s, to.id); onClose() }
  const n = moving.size
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal move-modal" data-pid="artifact-move">
        <h2>Move “{a.title}” to {to.name}</h2>
        <p className="muted small">An artifact is in the workspace of the session that made it. This moves that session.</p>
        {s && <div className="move-list">
          <div className="move-row">
            <span className="move-text">
              <span className="move-title">{s.title || 'Untitled session'}</span>
              <span className="muted small">
                {shortPath(s.cwd, machineOf(s.id))} · in {nameOf(wsOf(s))}{s.archived ? ' · archived' : ''}
                {kids > 0 && ` · with ${kids} ${kids === 1 ? 'session' : 'sessions'} it started`}
              </span>
            </span>
          </div>
        </div>}
        {others.length > 0 && (
          <div className="move-others">
            <div className="muted small">These artifacts go to {to.name} too:</div>
            <ul>
              {others.map((x) => <li key={x.name}>{x.title}</li>)}
            </ul>
          </div>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!s} onClick={go}>Move {n} {n === 1 ? 'session' : 'sessions'}</button>
        </div>
      </div>
    </div>
  )
}
