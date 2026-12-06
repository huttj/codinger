import { Fragment, useEffect, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogos.tsx'
import { modelLabel } from '../../../shared/models.ts'
import type { AgentLimits, SessionGroup, SessionMeta, Settings, Usage } from '../../../shared/types.ts'
import { rollUp, suggestedPrice } from '../../../shared/agentplans.ts'
import { PROVIDER_NAMES, type ProviderId } from '../../../shared/providers.ts'
import { artifactIn } from '../store.ts'
import { api, sendAsksOf, changed, closeSession, here, showArchive, currentMachine, currentWorkspace, hubLabel, LOCAL, localId, machineList, machineOf, groupToWorkspace, moveToWorkspace, offline, select, state, useStore, workspaces, wsOf, type Machine, labelOf, hasRemotes, remoteOn, setRemoteOn } from '../store.ts'
import { newTab, sessionUrl } from '../url.ts'
import { workspaceIn } from '../../../shared/workspaces.ts'
import { WorkspaceSelect, sendGroupItems, sendItems, workspaceAt, workspaceDragEnd, workspaceDragOpen } from './Workspaces.tsx'
import { fatigue, timeAgo } from '../util.ts'
import { Mascot, STATUS_LABEL } from './Mascot.tsx'
import { NewSession } from './NewSession.tsx'
import { ArchiveIcon, ChevronIcon, ChildIcon, CloudIcon, DesktopIcon, GearIcon, LaptopIcon, PlusIcon, SearchIcon, TerminalIcon, XIcon } from './Icons.tsx'
import { TasksDialog } from './TasksDialog.tsx'
import { ArtifactIcon } from './Artifacts.tsx'
import type { Artifact } from '../../../shared/artifacts.ts'
import { SettingsDialog } from './SettingsDialog.tsx'
import { cacheOf, minutes, spendOf, useNow } from '../cache.ts'
import { CostBanner, useCosts } from './CostPanel.tsx'
import type { Page } from './SettingsDialog.tsx'
import { shortPath } from './DirPicker.tsx'
import { NEEDS_YOU } from '../favicon.tsx'

// A session that stopped with an error, or that left an item marked critical: shown in red.
const alertOf = (s: SessionMeta) => s.status === 'error' || !!s.pendingCritical

// Sessions in alert come first, then the others that need you, then the ones at work, then the
// finished ones. A session nested under another lifts it to its own tier.
const own = (s: SessionMeta) => alertOf(s) ? -1 : s.status === 'working' ? 1 : s.status === 'idle' || s.status === 'new' ? 2 : 0
function tiers(list: SessionMeta[], same = (a: SessionMeta, b: SessionMeta) => a.cwd === b.cwd) {
  const t = new Map(list.map((s) => [s.id, own(s)]))
  const byId = new Map(list.map((s) => [s.id, s]))
  for (const s of list) {
    const seen = new Set<string>()
    const up = (x: SessionMeta) => x.parentId ? byId.get(x.parentId) : undefined
    for (let p = up(s); p && same(p, s) && !seen.has(p.id); p = up(p)) {
      seen.add(p.id)
      t.set(p.id, Math.min(t.get(p.id)!, own(s)))
    }
  }
  return (s: SessionMeta) => t.get(s.id)!
}
// On a shut machine or group: how many sessions in it wait on you, as the tab's icon counts them.
function NeedBadge({ list }: { list: SessionMeta[] }) {
  const n = list.filter((s) => s.kind === 'worker' && !s.archived && (NEEDS_YOU.includes(s.status) || alertOf(s))).length
  return n > 0 ? <span className="need-badge">{Math.min(n, 99)}</span> : null
}

export function treeOf(list: SessionMeta[]): { s: SessionMeta; depth: number; parent: string | null }[] {
  const ids = new Set(list.map((s) => s.id))
  const out: { s: SessionMeta; depth: number; parent: string | null }[] = []
  const walk = (parent: string | null, depth: number) => {
    for (const s of list) if ((s.parentId && ids.has(s.parentId) ? s.parentId : null) === parent) { out.push({ s, depth, parent }); walk(s.id, depth + 1) }
  }
  walk(null, 0)
  return out
}

// Press and drag a session (with any nested under it) or a group's name up or
// down among its siblings, which share a data-sort-key. The others slide aside
// to make room; letting go puts it there. A session let go over another group
// (data-group) moves there instead; a free one (a critter in a group's bottom
// line) only moves between groups. A session, or a group you made (key …|groups), let go over a
// workspace's name moves to that workspace (onWorkspace). A finger holds still a moment first,
// so that a swipe scrolls the list.
// away: over another group or a workspace: the dragged one fades, so the place it goes to shows.
type Drag = { key: string; id: string; dx: number; dy: number; shift: Record<string, number>; over: string | null; away?: boolean }
function useDragSort(onDrop: (key: string, ids: string[]) => void, onMove?: (id: string, group: string) => void, onWorkspace?: (key: string, id: string, ws: string) => void) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const moved = useRef(false)
  // from: the group it is in, if it can move to another; free: it follows the pointer both ways.
  const start = (e: React.PointerEvent, key: string, id: string, from?: string, free = false) => {
    if (e.button !== 0 || (e.target as Element).closest('.row-close, .face-close, .group-head button, .group-head input, .machine-head button')) return
    const nav = (e.currentTarget as HTMLElement).closest('nav')
    if (!nav) return
    // What scrolls: the body of a machine's pane (a machine's head is not in one, so the list).
    const scroller = (e.currentTarget as HTMLElement).closest<HTMLElement>('.pane-body') ?? nav
    const scope = (e.currentTarget as HTMLElement).closest('.groups')
    const x0 = e.clientX, y0 = e.clientY
    // The list can scroll while you drag (a wheel, a trackpad): the dragged one stays under the pointer.
    const top0 = scroller.scrollTop
    let last = { x: x0, y: y0 }
    const lift = (y: number) => y - y0 + scroller.scrollTop - top0
    moved.current = false
    // Where everything was when the drag began: the slots stay put while things slide.
    const els = [...nav.querySelectorAll<HTMLElement>('[data-sort-key]')].filter((el) => el.dataset.sortKey === key)
    const ids = els.map((el) => el.dataset.sortId!)
    const i = ids.indexOf(id)
    const rects = els.map((el) => el.getBoundingClientRect())
    const size = free ? 0 : i + 1 < els.length ? rects[i + 1].top - rects[i].top : rects[i].height + parseFloat(getComputedStyle(els[i]).marginBottom)
    const others = ids.filter((x) => x !== id)
    // A sibling slides aside once the dragged one covers most of it, whatever their heights.
    const slot = (dy: number) => {
      const top = rects[i].top + dy, bottom = rects[i].bottom + dy
      return rects.filter((r, k) => k < i ? top > r.bottom - 0.6 * r.height : k > i && bottom > r.top + 0.6 * r.height).length
    }
    // The other group under the pointer, if any.
    const groupAt = (x: number, y: number) => {
      if (from == null || !scope) return null
      const g = [...scope.querySelectorAll<HTMLElement>('[data-group]')].find((el) => {
        const r = el.getBoundingClientRect()
        return x >= r.left && x <= r.right && y >= r.top && y < r.bottom
      })?.dataset.group
      return g == null || g === from ? null : g
    }
    // The workspace of a session or a group you drag: the others take it (Workspaces.tsx).
    const group = key.endsWith('|groups')
    const dragged = state.sessions.find((x) => x.id === id)
    const wsFrom = group ? currentWorkspace().id : dragged ? wsOf(dragged) : ''
    const toWs = !!onWorkspace && (group || !!dragged)
    // While the selector's list is open, the dragged one goes back to its place, and a label with
    // its name follows the pointer over the list.
    let chip: HTMLElement | null = null
    const label = group ? (e.currentTarget as HTMLElement).querySelector('.group-name')?.textContent ?? '' : dragged?.title ?? ''
    const showChip = (on: boolean, x: number, y: number) => {
      if (!on) { chip?.remove(); chip = null; return }
      if (!chip) {
        chip = document.createElement('div')
        chip.className = 'drag-chip'
        chip.textContent = label
        document.body.append(chip)
      }
      chip.style.transform = `translate(${x + 14}px, ${y + 10}px)`
    }
    let held = e.pointerType !== 'touch'
    const hold = held ? 0 : window.setTimeout(() => {
      held = moved.current = true
      document.body.classList.add('sorting')
      setDrag({ key, id, dx: 0, dy: 0, shift: {}, over: null })
    }, 400)
    // Once it holds, the finger moves the row, not the list.
    const noScroll = (ev: TouchEvent) => { if (held) ev.preventDefault() }
    const move = (ev: { clientX: number; clientY: number }) => {
      last = { x: ev.clientX, y: ev.clientY }
      const dx = ev.clientX - x0, dy = lift(ev.clientY)
      if (!held) { if (Math.hypot(dx, ev.clientY - y0) > 8) end(); return }
      if (!moved.current && Math.hypot(free ? dx : 0, dy) < 5) return
      if (!moved.current) { moved.current = true; document.body.classList.add('sorting') }
      const over = groupAt(ev.clientX, ev.clientY)
      // A session over the workspace selector, or a workspace's name in its list.
      const ws = toWs ? workspaceAt(ev.clientX, ev.clientY, wsFrom) : null
      const listOpen = toWs && workspaceDragOpen()
      showChip(listOpen, ev.clientX, ev.clientY)
      const shift: Record<string, number> = {}
      if (!free && over == null && ws == null && !listOpen) {
        const to = slot(dy)
        others.forEach((x, j) => { if (j < i && j >= to) shift[x] = size; else if (j >= i && j < to) shift[x] = -size })
      }
      setDrag({ key, id, dx: free && !listOpen ? dx : 0, dy: listOpen ? 0 : dy, shift, over, away: over != null || ws != null || listOpen })
    }
    const end = () => {
      clearTimeout(hold)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('touchmove', noScroll)
      scroller.removeEventListener('scroll', scrolled)
      document.body.classList.remove('sorting')
      setDrag(null)
      showChip(false, 0, 0)
      workspaceDragEnd()
    }
    const cancel = () => { end(); setTimeout(() => { moved.current = false }) }
    const up = (ev: PointerEvent) => {
      const ws = moved.current && toWs ? workspaceAt(ev.clientX, ev.clientY, wsFrom) : null
      const listOpen = toWs && workspaceDragOpen()
      end()
      if (!moved.current) return
      // The click that ends a drag selects nothing.
      setTimeout(() => { moved.current = false })
      if (ws != null) return onWorkspace?.(key, id, ws)
      // Let go over the open list but not on a workspace: nothing moves.
      if (listOpen) return
      const over = groupAt(ev.clientX, ev.clientY)
      if (over != null) return onMove?.(id, over)
      if (free) return
      const order = [...others]
      order.splice(slot(lift(ev.clientY)), 0, id)
      if (order.some((x, k) => x !== ids[k])) onDrop(key, order)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('touchmove', noScroll, { passive: false })
    const scrolled = () => { if (moved.current) move({ clientX: last.x, clientY: last.y }) }
    scroller.addEventListener('scroll', scrolled)
  }
  // Props for one sortable element.
  const sortable = (key: string, id: string) => {
    const on = drag?.key === key
    const dx = on && drag.id === id ? drag.dx : 0
    const dy = !on ? 0 : drag.id === id ? drag.dy : drag.shift[id] ?? 0
    return {
      'data-sort-key': key,
      'data-sort-id': id,
      onClickCapture: (e: React.MouseEvent) => { if (moved.current) { e.stopPropagation(); e.preventDefault() } },
      className: !on ? '' : drag.id === id ? ` dragged${drag.away ? ' away' : ''}` : ' sliding',
      // translate, not transform: the browser applies scale (.dragged.away) after translate and
      // before transform, so a transform would get smaller too and leave the row behind the pointer.
      style: dx || dy ? { translate: `${dx}px ${dy}px` } : undefined,
    }
  }
  return { start, sortable, over: drag?.over ?? null }
}

const short = shortPath

export function Sidebar({ width }: { width: number }) {
  const st = useStore()
  const [newIn, setNewIn] = useState<{ cwd: string; machine?: string; group?: string } | null>(null)
  // Settings, on its page: in the page's address (url.ts). true: the page you looked at last.
  const setSettings = (p: Page | true) => { state.settingsPage = p === true ? localStorage.getItem('codinger.settingsPage') ?? 'general' : p; changed() }
  const [tasks, setTasks] = useState(false)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const openMenu = (e: React.MouseEvent, items: MenuItem[]) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, items }) }
  const local = st.machines[LOCAL]
  const others = machineList().filter((m) => m.name !== LOCAL)
  const away = offline()
  const custom = st.sessions.some((x) => x.order != null)
  const u = st.usage
  // The other machines show under this one's sessions while you show remote sessions; on the web (no machine of its own) always.
  const remote = !local || remoteOn()
  // Machines move like folders: drag one by its head.
  // The panes of each workspace keep their own order, sizes, and whether each is shut.
  const ws = currentWorkspace().id
  const drag = useDragSort((_key, names) => { state.paneOrder = { ...state.paneOrder, [ws]: names }; changed() })
  // The panes of the list: this machine's, then the other machines' while they show, then the
  // machines that are not connected now (known only by name). Each has a head when there is more
  // than one, and you can shut it.
  type Pane = { name: string; m?: Machine }
  // They go in the order you dragged them to in this workspace ('' is this machine), the others after.
  const order = st.paneOrder[ws] ?? st.machineOrder
  const panes: Pane[] = [
    ...(local ? [{ name: LOCAL, m: local }] : []),
    ...(remote ? [...others.map((m) => ({ name: m.name, m })), ...away.filter((n) => !st.machines[n]).map((name) => ({ name }))] : []),
  ].map((p, i) => ({ p, at: order.includes(p.name) ? order.indexOf(p.name) : 1000 + i })).sort((a, b) => a.at - b.at).map(({ p }) => p)
  const heads = panes.length > 1 || !local
  // A machine that is not connected starts shut, and stays open once you open it (open:<workspace>:<name>).
  const off = (p: Pane) => p.name !== LOCAL && !p.m?.connected
  const shutKey = (p: Pane) => `${off(p) ? 'open' : 'pane'}:${ws}:${p.name || '@local'}`
  const isShut = (p: Pane) => heads && (off(p) ? !st.collapsed.includes(shutKey(p)) : st.collapsed.includes(shutKey(p)))
  const toggle = (p: Pane) => {
    const k = shutKey(p)
    state.collapsed = st.collapsed.includes(k) ? st.collapsed.filter((n) => n !== k) : [...st.collapsed, k]
    changed()
  }
  // How much of the height an open pane takes, against the others (kept in the browser).
  const sizes = st.paneSizes[ws] ?? {}
  const weight = (name: string) => sizes[name || '@local'] ?? 1
  // The open panes share all the height: flex-grow values that add up to less than 1 would leave some empty.
  const openWeight = panes.filter((p) => !isShut(p)).reduce((t, p) => t + weight(p.name), 0) || 1
  const [resizing, setResizing] = useState<number | null>(null)
  // Drag the line between two panes: the one above and the one below share their height anew.
  // Each keeps at least 80px.
  const resize = (e: React.PointerEvent, i: number, a: string, b: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    const nav = (e.currentTarget as HTMLElement).closest('nav')
    const elA = nav?.querySelector(`[data-pane="${CSS.escape(a)}"]`), elB = nav?.querySelector(`[data-pane="${CSS.escape(b)}"]`)
    if (!elA || !elB) return
    const hA = elA.getBoundingClientRect().height, hB = elB.getBoundingClientRect().height
    const sum = weight(a) + weight(b), y0 = e.clientY, min = 80
    const move = (ev: PointerEvent) => {
      const dy = Math.max(min - hA, Math.min(hB - min, ev.clientY - y0))
      state.paneSizes = { ...state.paneSizes, [ws]: { ...sizes, [a || '@local']: sum * (hA + dy) / (hA + hB), [b || '@local']: sum * (hB - dy) / (hA + hB) } }
      changed()
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('resizing-pane')
      setResizing(null)
    }
    document.body.classList.add('resizing-pane')
    setResizing(i)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const tree = (machine: string) => <MachineTree machine={machine} onNew={(cwd, group) => setNewIn({ cwd, machine, group: group || undefined })} onMenu={openMenu} />
  return (
    <aside className="sidebar" style={{ width }}>
      <div className="side-actions">
        <WorkspaceSelect />
        {hasRemotes() && <RemoteToggle />}
        {/* Opens the palette (Palette.tsx), as ⌘K does: the way in on a phone. */}
        <button className="icon-btn side-search" aria-label="Search" data-tip="Search (⌘K)" onClick={() => window.dispatchEvent(new Event('codinger:palette'))}><SearchIcon size={16} /></button>
        <button className="primary" onClick={() => setNewIn({ cwd: '', machine: local ? LOCAL : others[0]?.name })}><PlusIcon size={13} />New</button>
        {/* Only on a phone, where the sidebar covers the page: its close button. A lost connection shows as a banner (main.tsx: Offline). */}
        <button className="icon-btn side-hide" aria-label="Hide sessions" onClick={() => { state.sideOpen = false; changed() }}><XIcon size={18} /></button>
      </div>
      {/* Only the sessions that need you as rows, the rest as critters; or every session as a row;
          or the archived sessions, with a filter by folder that stays above the list. */}
      <div className="side-filter">
        {([false, true] as const).map((v) => <button key={String(v)} className={!st.showArchived && st.sideAll === v ? 'on' : ''} onClick={() => { state.sideAll = v; if (st.showArchived) showArchive(false); else changed() }}>{v ? 'All sessions' : 'Needs me'}</button>)}
        <button className={`side-archived${st.showArchived ? ' on' : ''}`} data-pid="show-archived" aria-label="Archived sessions" aria-pressed={st.showArchived} data-tip="Archived sessions" onClick={() => showArchive(!st.showArchived)}><ArchiveIcon size={14} /></button>
      </div>
      {st.showArchived && <>
        <ArchiveFilter machines={[...(local ? [LOCAL] : []), ...(remote ? others.map((m) => m.name) : [])]} />
      </>}
      <nav className={`tree panes${st.showArchived ? ' archived' : ''}`}>
        {panes.map((p, i) => {
          const shut = isShut(p)
          // A pane moves like a folder: drag it by its head.
          const d = heads ? drag.sortable('machines', p.name) : null
          // The line above a pane changes the sizes of the nearest open panes above and below it.
          const above = panes.slice(0, i).reverse().find((x) => !isShut(x)), below = panes.slice(i).find((x) => !isShut(x))
          return <Fragment key={p.name || '@local'}>
            {i > 0 && above && below && <div className={`splitter splitter-v pane-split${resizing === i ? ' on' : ''}`} onPointerDown={(e) => resize(e, i, above.name, below.name)} />}
            <div {...d} data-pane={p.name} className={`machine pane${shut ? ' shut' : ''}${p.m ? '' : ' off'}${heads ? '' : ' alone'}${d?.className ?? ''}`} style={{ ...d?.style, flexGrow: shut ? 0 : 100 * weight(p.name) / openWeight }}>
              {heads && (
                <div className="machine-head"
                  onPointerDown={d ? (e) => drag.start(e, 'machines', p.name) : undefined}
                  onClick={() => toggle(p)}>
                  <ChevronIcon size={11} className="machine-chevron" />
                  <DeviceIcon m={p.m ?? ({ name: p.name, platform: '', connected: false } as unknown as Machine)} />
                  <span className="machine-name">{p.name ? labelOf(p.name) : st.self ? labelOf(st.self) : 'This machine'}</span>
                  {shut && !st.showArchived && p.m && <NeedBadge list={p.m.sessions.filter((s) => wsOf(s) === currentWorkspace().id)} />}
                  {p.m && p.name !== LOCAL && !p.m.connected && <span className="conn off" />}
                  {!p.m && <span className="muted">not connected</span>}
                  {p.m && <button className="link" title={`New session on ${p.name ? labelOf(p.name) : 'this machine'}`} onClick={(e) => { e.stopPropagation(); setNewIn({ cwd: '', machine: p.name }) }}>+</button>}
                </div>
              )}
              {!shut && (
                <div className="pane-body">
                  {p.m ? tree(p.name) : <div className="muted pad">Not connected. Its sessions show when it connects again.</div>}
                  {p.m && !p.m.sessions.some((s) => s.kind === 'worker' && s.archived === st.showArchived && wsOf(s) === currentWorkspace().id) && <div className="muted pad">{st.showArchived ? 'No archived sessions in this workspace.' : workspaces().length > 1 ? 'No sessions in this workspace yet.' : 'No sessions yet.'}</div>}
                </div>
              )}
            </div>
          </Fragment>
        })}
        {!panes.length && <div className="muted pad">No other machines. Connect one in Settings → Remote access on that machine.</div>}
      </nav>
      <CostBanner open={() => setSettings('cost')} />
      <div className="side-bottom">
      {/* Float above the line, so they take no room from the footer: your groups or one group for
          each folder, and Reset order once you have moved sessions. */}
      {(custom || !st.showArchived) && <div className="side-float">
        {!st.showArchived && <div className="group-mode" role="radiogroup" aria-label="Group sessions by" data-pid="group-mode">
          {([[false, 'Groups'], [true, 'Folders']] as const).map(([v, label]) => (
            <button key={label} role="radio" aria-checked={st.groupByFolder === v} className={st.groupByFolder === v ? 'on' : ''} onClick={() => { state.groupByFolder = v; changed() }}>{label}</button>
          ))}
        </div>}
        {custom && <button className="reset-order" title="Sort sessions by status again, newest first, on each machine" onClick={() => { for (const m of machineList()) void api('/api/sessions/order', 'DELETE', undefined, m.name) }}>Reset order</button>}
      </div>}
      <div className="side-foot">
        <button className="link" title={st.web ? `Settings of ${currentMachine()}` : 'Settings'} onClick={() => setSettings(true)}><GearIcon size={14} /></button>
        <div className="side-foot-mid">
          <LimitsRollUp u={u} onClick={() => setSettings('cost')} />
        </div>
        {st.artifacts.length > 0 && <button className={`link side-artifacts${st.page === 'artifacts' ? ' on' : ''}`} title={`Artifacts: ${st.artifacts.filter((a) => artifactIn(a)).length}`} onClick={() => { state.page = state.page === 'artifacts' ? null : 'artifacts'; state.sideOpen = false; changed() }}><ArtifactIcon size={14} /></button>}
        {st.tasks.length > 0 && (() => {
          const running = st.tasks.filter((t) => !t.ended).length
          return <button className="link side-tasks" title={`Tasks: ${running} running`} onClick={() => setTasks(true)}><TerminalIcon size={14} />{running > 0 && <span>{running}</span>}</button>
        })()}
      </div>
      </div>
      {newIn !== null && <NewSession cwd={newIn.cwd} machine={newIn.machine} group={newIn.group} onClose={() => setNewIn(null)} />}
      {st.settingsPage && <SettingsDialog onClose={() => { state.settingsPage = null; changed() }} />}
      {tasks && <TasksDialog onClose={() => setTasks(false)} />}
      {menu && <CtxMenu at={menu} onClose={() => setMenu(null)} />}
    </aside>
  )
}

// Next to the workspace selector, on a machine's own page that knows other machines: whether the
// list (and the search) shows their sessions too, under a head for each machine. Each workspace
// keeps its own choice. A grey outline when off, filled in the accent colour when on.
export function RemoteToggle({ labeled = false }: { labeled?: boolean }) {
  useStore()
  const on = remoteOn()
  return (
    <button className={`${labeled ? 'pal-sort pal-toggle pal-remote' : 'icon-btn side-remote'}${on ? ' on' : ''}`} data-pid="remote-toggle" aria-pressed={on} aria-label="Show remote sessions"
      data-tip={labeled ? undefined : on ? 'Remote sessions: shown' : 'Remote sessions: hidden'} onClick={() => setRemoteOn(!on)}>
      <CloudIcon size={labeled ? 13 : 16} filled={on} />{labeled && 'Remote'}
    </button>
  )
}

// A small cloud at the corner of the critter of a session on another machine.
// tip: false in a critter of the dock, whose own tooltip names the machine.
function RemoteMark({ s, tip = true }: { s: SessionMeta; tip?: boolean }) {
  const m = machineOf(s.id)
  if (!m || !state.machines[LOCAL]) return null
  return <span className="remote-mark" data-tip={tip ? `On ${labelOf(m)}` : undefined} data-tip-at="right"><CloudIcon size={12} /></span>
}

// Does a session match the text of the archived view's filter? The full path of a folder that
// one of the sessions has matches only that folder, not the folders under it; other text
// matches each session whose folder or name has it.
type Archived = { cwd: string; machine: string; title: string }
function archiveMatch(q: string, sessions: Archived[]) {
  const paths = (s: Archived) => [s.cwd.toLowerCase(), shortPath(s.cwd, s.machine).toLowerCase()]
  if (!q) return () => true
  const exact = sessions.some((s) => paths(s).includes(q))
  return (s: Archived) => exact ? paths(s).includes(q) : paths(s).some((p) => p.includes(q)) || s.title.toLowerCase().includes(q)
}

// The filter of the archived view: a box that suggests the folders and the sessions of the
// archived view as you type, and a checkbox that puts the sessions under their folders. The
// list shows 5 lines and scrolls to the others. With the box empty, all folders and sessions,
// newest first; with a folder's full path in it, all folders and the sessions in that folder;
// with other text, the folders and the session names that have it, those that start with it
// first. A folder you pick goes in the box; a session you pick opens.
type Option = { kind: 'folder'; path: string; n: number; newest: number } | { kind: 'session'; s: SessionMeta; machine: string }
function ArchiveFilter({ machines }: { machines: string[] }) {
  const st = useStore()
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  const q = st.archiveQuery.trim().toLowerCase()
  const folders = new Map<string, { path: string; n: number; newest: number }>()
  const sessions: { s: SessionMeta; machine: string; path: string }[] = []
  for (const machine of machines) for (const s of st.machines[machine]?.sessions ?? []) {
    if (s.kind !== 'worker' || !s.archived || wsOf(s) !== currentWorkspace().id) continue
    const path = shortPath(s.cwd, machine)
    const f = folders.get(path) ?? { path, n: 0, newest: 0 }
    folders.set(path, { path, n: f.n + 1, newest: Math.max(f.newest, s.createdAt) })
    sessions.push({ s, machine, path })
  }
  const picked = [...folders.keys()].find((p) => p.toLowerCase() === q)
  const typed = q && !picked ? q : ''
  const first = (name: string) => name.toLowerCase().startsWith(typed) ? 0 : 1
  const dirs: Option[] = [...folders.values()]
    .filter((f) => !typed || f.path.toLowerCase().includes(typed))
    .sort((a, b) => (typed ? first(nameOf(a.path)) - first(nameOf(b.path)) : 0) || b.newest - a.newest)
    .slice(0, 100).map((f) => ({ kind: 'folder', ...f }))
  const named: Option[] = sessions
    .filter((x) => picked ? x.path === picked : !typed || x.s.title.toLowerCase().includes(typed))
    .sort((a, b) => (typed ? first(a.s.title) - first(b.s.title) : 0) || b.s.lastActivity - a.s.lastActivity)
    .slice(0, 100).map((x) => ({ kind: 'session', s: x.s, machine: x.machine }))
  const options = [...dirs, ...named]
  // The list opens on the folder in the box, or on the line the arrow keys reach.
  const shown = open && options.length > 0
  useEffect(() => {
    if (!shown) return
    const el = list.current?.querySelector(at >= 0 ? '.archive-option.on' : '.archive-option.picked')
    el?.scrollIntoView({ block: 'nearest' })
  }, [shown, at, picked])
  const set = (v: string) => { state.archiveQuery = v; changed(); setAt(-1) }
  const pick = (o: Option) => {
    if (o.kind === 'folder') set(o.path)
    else select(o.s.id)
    setOpen(false)
  }
  const line = (o: Option, i: number) => (
    <div key={o.kind === 'folder' ? `d:${o.path}` : `s:${o.s.id}`} role="option" aria-selected={i === at}
      className={`archive-option${i === at ? ' on' : ''}${o.kind === 'folder' && o.path === picked ? ' picked' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); pick(o) }} onMouseEnter={() => setAt(i)}>
      {o.kind === 'folder' ? <>
        <span className="archive-option-name">{nameOf(o.path)}</span>
        <span className="archive-option-path">{o.path}</span>
        <span className="archive-option-n">{o.n}</span>
      </> : <>
        <span className="archive-option-name">{o.s.title}</span>
        <span className="archive-option-path">{nameOf(shortPath(o.s.cwd, o.machine))}</span>
        <span className="archive-option-n">{timeAgo(o.s.lastActivity)}</span>
      </>}
    </div>
  )
  return (
    <div className="archive-filter">
      <div className="archive-search">
        <input type="search" placeholder="Filter by folder or name" value={st.archiveQuery} data-pid="archive-filter"
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => { setOpen(false); setAt(-1) }}
          onChange={(e) => { set(e.target.value); setOpen(true) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setOpen(true)
              // From the line you reached, or else from the folder in the box.
              const n = options.length, from = at >= 0 ? at : options.findIndex((o) => o.kind === 'folder' && o.path === picked)
              if (n) setAt(e.key === 'ArrowDown' ? (from + 1) % n : from < 0 ? n - 1 : (from - 1 + n) % n)
            } else if (e.key === 'Enter' && open && options[at]) pick(options[at])
            else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false) }
          }} />
        {shown && (
          <div ref={list} className="archive-options" role="listbox">
            {dirs.length > 0 && <div className="archive-options-head">Folders</div>}
            {dirs.map((o, i) => line(o, i))}
            {named.length > 0 && <div className="archive-options-head">Sessions</div>}
            {named.map((o, i) => line(o, dirs.length + i))}
          </div>
        )}
      </div>
      <label><input type="checkbox" checked={st.archiveByFolder} data-pid="archive-by-folder" onChange={(e) => { state.archiveByFolder = e.target.checked; changed() }} /> By folder</label>
    </div>
  )
}

// A machine's icon: laptop or desktop, and what it runs.
const OS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
function DeviceIcon({ m, tip = true }: { m: Machine; tip?: boolean }) {
  // The only tooltip on a machine's head: on its icon, not on the head you click and drag.
  const title = `${labelOf(m.name)}${labelOf(m.name) !== m.name ? ` (${m.name})` : ''}: ${m.device === 'laptop' ? 'laptop' : m.device === 'desktop' ? 'desktop' : 'computer'}${OS[m.platform] ? `, ${OS[m.platform]}` : ''}, ${m.connected ? `connected through ${hubLabel()}` : 'reconnecting…'}`
  const Icon = m.device === 'desktop' ? DesktopIcon : LaptopIcon
  return <span className="device" data-tip={tip ? title : undefined}><Icon os={m.platform} size={tip ? 18 : 15} /></span>
}

// The groups you made on a machine, in your order. A session is in one, or in
// none: those go last, under "No group".
const NONE = ''
const groupsOf = (machine: string): SessionGroup[] => state.machines[machine]?.settings.groups ?? []
// The groups of the workspace on view; a group of a workspace you removed is in main.
const groupWs = (g: SessionGroup) => workspaceIn(g.workspace, workspaces())
const shownGroups = (machine: string) => groupsOf(machine).filter((g) => groupWs(g) === currentWorkspace().id)
function saveGroups(machine: string, groups: SessionGroup[]) {
  const m = state.machines[machine]
  if (!m) return
  m.settings = { ...m.settings, groups }
  changed()
  void api('/api/settings', 'PUT', { groups }, machine)
}
// A group you are naming: a new one, or one you double-clicked.
let naming: string | null = null
function newGroup(machine: string) {
  const ws = currentWorkspace().id
  const g = { id: Math.random().toString(36).slice(2, 10), name: 'New group', ...(ws !== 'main' ? { workspace: ws } : {}) }
  naming = g.id
  saveGroups(machine, [...groupsOf(machine), g])
  return g.id
}
// The server moves the sessions it started along with it.
function moveToGroup(s: SessionMeta, group: string) {
  const machine = machineOf(s.id), m = state.machines[machine]
  if (!m) return
  m.sessions = m.sessions.map((x) => x.id === s.id ? { ...x, group: group || undefined } : x)
  changed()
  void api(`/api/sessions/${s.id}`, 'PATCH', { group: group || null }, machine)
}

// Drag the critter in a session's head onto a group in the sidebar to move the session there.
// You pick the critter up: it leaves the head, and a copy that tilts and wiggles follows the
// pointer. The group under it shows the drop outline.
let headOver: { machine: string; group: string } | null = null
export function dragToGroup(e: React.PointerEvent, s: SessionMeta) {
  if (e.button !== 0 || e.pointerType === 'touch' || s.kind !== 'worker') return
  const src = e.currentTarget as HTMLElement
  const machine = machineOf(s.id)
  const x0 = e.clientX, y0 = e.clientY
  const r = src.getBoundingClientRect()
  let ghost: HTMLElement | null = null
  const groupAt = (x: number, y: number) => {
    const scope = document.querySelector<HTMLElement>(`.groups[data-machine="${CSS.escape(machine)}"]`)
    const g = scope && [...scope.querySelectorAll<HTMLElement>('[data-group]')].find((el) => {
      const b = el.getBoundingClientRect()
      return x >= b.left && x <= b.right && y >= b.top && y < b.bottom
    })?.dataset.group
    const known = new Set(shownGroups(machine).map((x) => x.id))
    const now = s.group && known.has(s.group) ? s.group : NONE
    return g == null || g === now ? null : g
  }
  const show = (g: string | null) => {
    if ((headOver?.group ?? null) === g) return
    headOver = g == null ? null : { machine, group: g }
    changed()
  }
  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
      ghost = document.createElement('div')
      Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, zIndex: '1000', pointerEvents: 'none' })
      const copy = src.cloneNode(true) as HTMLElement
      copy.classList.add('critter-lift')
      ghost.append(copy)
      document.body.append(ghost)
      src.style.visibility = 'hidden'
      document.body.classList.add('sorting')
    }
    ghost.style.transform = `translate(${ev.clientX - x0}px, ${ev.clientY - y0}px)`
    show(workspaceAt(ev.clientX, ev.clientY, wsOf(s)) == null ? groupAt(ev.clientX, ev.clientY) : null)
  }
  const end = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', end)
    ghost?.remove()
    src.style.visibility = ''
    document.body.classList.remove('sorting')
    show(null)
    workspaceDragEnd()
  }
  const up = (ev: PointerEvent) => {
    const ws = ghost ? workspaceAt(ev.clientX, ev.clientY, wsOf(s)) : null
    const g = ghost && ws == null ? groupAt(ev.clientX, ev.clientY) : null
    end()
    if (ws != null) return moveToWorkspace(s, ws)
    if (g != null) moveToGroup(s, g === '+' ? newGroup(machine) : g)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', end)
}

// One machine's sessions, by the groups you made. In a group, the sessions that need
// you are rows; the others are critters in one line at the bottom, unless you show all.
// A shut group shows only its head.
function MachineTree({ machine, onNew, onMenu }: { machine: string; onNew(cwd: string, group: string): void; onMenu(e: React.MouseEvent, items: MenuItem[]): void }) {
  const st = useStore()
  const m = st.machines[machine]
  // Only the workspace on view: its groups, and its sessions.
  const ws = currentWorkspace().id
  const groups = (m?.settings.groups ?? []).filter((g) => groupWs(g) === ws)
  const all0 = m?.settings.groups ?? []
  const known = new Set(groups.map((g) => g.id))
  const gid = (s: SessionMeta) => s.group && known.has(s.group) ? s.group : NONE
  // Archived: only the sessions whose folder has the text you typed, and by folder if you ask.
  const q = st.showArchived ? st.archiveQuery.trim().toLowerCase() : ''
  const byDir = st.showArchived ? st.archiveByFolder : st.groupByFolder
  const shown = (m?.sessions ?? []).filter((s) => s.kind === 'worker' && s.archived === st.showArchived && wsOf(s) === ws)
  const match = archiveMatch(q, shown.map((s) => ({ cwd: s.cwd, machine, title: s.title })))
  const workers = shown.filter((s) => match({ cwd: s.cwd, machine, title: s.title }))
  const tier = tiers(workers, (a, b) => byDir ? a.cwd === b.cwd : gid(a) === gid(b))
  const place = (s: SessionMeta) => s.order ?? -1
  // Starred sessions go first in their group, then the tiers.
  const star = (s: SessionMeta) => s.starred ? 0 : 1
  workers.sort((a, b) => star(a) - star(b) || tier(a) - tier(b) || place(a) - place(b) || b.createdAt - a.createdAt)
  const loose = workers.filter((s) => gid(s) === NONE)
  // Archived: only the groups with something in them. By folder: one section for each folder,
  // the folder with the newest session first. You cannot drag these or rename them.
  const sections = byDir
    ? [...new Set(workers.map((s) => s.cwd))]
      .map((cwd) => ({ g: { id: `dir:${cwd}`, name: shortPath(cwd, machine) }, list: workers.filter((s) => s.cwd === cwd) }))
      .sort((a, b) => Math.max(...b.list.map((s) => s.createdAt)) - Math.max(...a.list.map((s) => s.createdAt)))
    : [...groups, ...(loose.length ? [{ id: NONE, name: 'No group' }] : [])]
      .map((g) => ({ g, list: workers.filter((s) => gid(s) === g.id) }))
      .filter(({ list }) => list.length || !st.showArchived)
  const all = st.sideAll || st.showArchived
  const { start, sortable, over } = useDragSort((key, ids) => {
    if (!m) return
    if (key === `${machine}|groups`) {
      // The groups of other workspaces keep their places after these.
      saveGroups(machine, [...ids.map((id) => groups.find((g) => g.id === id)!).filter(Boolean), ...all0.filter((g) => !known.has(g.id))])
      return
    }
    m.sessions = m.sessions.map((s) => ids.includes(s.id) ? { ...s, order: ids.indexOf(s.id) } : s)
    void api('/api/sessions/order', 'PUT', { ids: ids.map(localId) }, machine)
    changed()
  }, (id, group) => {
    const s = m?.sessions.find((x) => x.id === id)
    if (s) moveToGroup(s, group === '+' ? newGroup(machine) : group)
  }, (key, id, to) => {
    if (key === `${machine}|groups`) return groupToWorkspace(machine, id, to)
    const s = m?.sessions.find((x) => x.id === id)
    if (s) moveToWorkspace(s, to)
  })
  const rename = (g: SessionGroup, name: string) => {
    naming = null
    if (name.trim() && name.trim() !== g.name) saveGroups(machine, all0.map((x) => x.id === g.id ? { ...x, name: name.trim() } : x))
    else changed()
  }
  const groupMenu = (g: SessionGroup) => (e: React.MouseEvent) => {
    const send = sendGroupItems(machine, g)
    onMenu(e, [
      { label: 'Rename', run: () => { naming = g.id; changed() } },
      { label: 'Delete group', run: () => saveGroups(machine, all0.filter((x) => x.id !== g.id)) },
      // The group with all its sessions, as a session's own menu offers.
      ...(send.length ? ['line', { head: 'Move to' }, { label: 'Workspace', sub: send }] as MenuItem[] : []),
    ])
  }
  if (m?.access?.level === 'none') return <div className="muted pad">{labelOf(machine)} shares nothing with {state.web ? hubLabel() : 'this machine'}.</div>
  if (!sections.length) return q && (m?.sessions ?? []).some((s) => s.kind === 'worker' && s.archived && wsOf(s) === ws) ? <div className="muted pad">No folder or session matches “{st.archiveQuery.trim()}”.</div> : null
  const dropOn = (g: string) => over === g || (headOver?.machine === machine && headOver.group === g)
  return <div className="groups" data-machine={machine}>{sections.map(({ g, list }) => {
    const shutKey = `group:${machine}:${g.id}`
    const shut = st.collapsed.includes(shutKey)
    // A group you made: you can drag it, rename it, and drag sessions into it.
    const mine = !byDir && !!g.id
    const sg = mine ? sortable(`${machine}|groups`, g.id) : null
    const needs = list.filter((s) => own(s) <= 0)
    const rows = shut ? [] : all ? list : needs
    // The rest in the order they came, starred ones first, so that a critter keeps its place in the line.
    const rest = all ? [] : list.filter((s) => own(s) > 0).sort((a, b) => star(a) - star(b) || a.createdAt - b.createdAt)
    // Shown as a tree, a session and those nested under it move as one.
    const ids = new Set(rows.map((x) => x.id))
    const nest = all && !shut
    const kids = (parent: string | null) => rows.filter((x) => (nest && x.parentId && ids.has(x.parentId) ? x.parentId : null) === parent)
    const branch = (x: SessionMeta, depth: number): React.ReactNode => {
      const key = `${machine}|${g.id}|${nest && x.parentId && ids.has(x.parentId) ? x.parentId : ''}`
      const b = sortable(key, x.id)
      return (
        <div key={x.id} {...b} className={`branch${b.className}`}>
          <Row s={x} depth={depth} active={st.selected === x.id} folder={!byDir} onPointerDown={(e) => start(e, key, x.id, byDir ? undefined : g.id)} onMenu={onMenu} />
          {kids(x.id).map((k) => branch(k, depth + 1))}
        </div>
      )
    }
    const toggle = () => { state.collapsed = shut ? state.collapsed.filter((n) => n !== shutKey) : [...state.collapsed, shutKey]; changed() }
    // A new session in a group starts in the folder of its latest one.
    const folder = [...list].sort((a, b) => b.createdAt - a.createdAt)[0]?.cwd ?? ''
    return (
      <div key={g.id || '-'} {...sg} data-group={byDir ? undefined : g.id} className={`group${shut ? ' shut' : ''}${dropOn(g.id) ? ' drop' : ''}${sg?.className ?? ''}`}>
        <div className={`group-head${mine ? '' : ' fixed'}${byDir ? ' dir' : ''}`} onPointerDown={mine ? (e) => start(e, `${machine}|groups`, g.id) : undefined} onClick={toggle} onContextMenu={mine ? groupMenu(g) : undefined}>
          <ChevronIcon size={11} className="group-chevron" />
          {naming === g.id
            ? <GroupName name={g.name} onDone={(name) => rename(g, name)} />
            : <span className="group-name" onDoubleClick={mine ? (e) => { e.stopPropagation(); naming = g.id; changed() } : undefined}>{g.name}</span>}
          {byDir && <span className="group-count">{list.length}</span>}
          {shut && <NeedBadge list={list} />}
          <button className="link" title={`New session in ${byDir ? g.name : g.id ? g.name : 'no group'}`} onClick={(e) => { e.stopPropagation(); onNew(folder, byDir ? '' : g.id) }}>+</button>
        </div>
        {kids(null).map((x) => branch(x, 0))}
        {!shut && rest.length > 0 && (
          <div className="dock">
            {rest.map((s) => {
              const d = sortable(`${machine}|dock`, s.id)
              const parent = s.parentId && m?.sessions.find((x) => x.id === s.parentId)
              return (
                <a key={s.id} {...d} href={sessionUrl(s.id, s)} draggable={false} className={`face${st.selected === s.id ? ' active' : ''}${alertOf(s) ? ' alert' : ''}${d.className}`}
                  data-tip={`${s.title}${parent ? ` (from ${parent.title})` : ''} · ${s.compacting ? 'compacting' : STATUS_LABEL[s.status]}${machine && st.machines[LOCAL] ? ` · on ${labelOf(machine)}` : ''}`} data-tip-at="right" data-tip-touch
                  onClick={(e) => { if (!newTab(e)) { e.preventDefault(); select(s.id) } }} onPointerDown={(e) => start(e, `${machine}|dock`, s.id, g.id, true)} onContextMenu={(e) => onMenu(e, rowItems(s))}>
                  <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={22} child={!!s.parentId} review={!!s.pendingReviews} starred={s.starred} />
                  <RemoteMark s={s} tip={false} />
                  {/* The open one can be archived from here, as a row can. */}
                  {st.selected === s.id && !s.archived && (
                    <span className="face-close" role="button" aria-label="Archive session" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void closeSession(s.id) }}><XIcon size={9} /></span>
                  )}
                </a>
              )
            })}
          </div>
        )}
        {!shut && !list.length && <div className="muted group-empty">Drag sessions here.</div>}
      </div>
    )
  })}
    {!st.showArchived && !byDir && <div data-group="+" className={`new-group${dropOn('+') ? ' drop' : ''}`} role="button" onClick={() => newGroup(machine)}>+ New group</div>}
  </div>
}

// A group's name as you type it: Enter or a click elsewhere keeps it, Escape does not.
function GroupName({ name, onDone }: { name: string; onDone(name: string): void }) {
  const [v, setV] = useState(name)
  const done = useRef(false)
  const finish = (x: string) => { if (!done.current) { done.current = true; onDone(x) } }
  return <input className="group-input" autoFocus value={v} onFocus={(e) => e.target.select()} onChange={(e) => setV(e.target.value)}
    onClick={(e) => e.stopPropagation()} onBlur={() => finish(v)}
    onKeyDown={(e) => { if (e.key === 'Enter') finish(v); if (e.key === 'Escape') finish(name) }} />
}

// The last part of a path: the folder's own name.
const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// The sessions that wrote an artifact or showed one, worked out once for each list of artifacts.
const madeBy = new WeakMap<Artifact[], Map<string, number>>()
function artifactsOf(artifacts: Artifact[], sid: string): number {
  let m = madeBy.get(artifacts)
  if (!m) {
    m = new Map()
    for (const a of artifacts) for (const id of new Set(a.edits.map((e) => here(e.sid)))) m.set(id, (m.get(id) ?? 0) + 1)
    madeBy.set(artifacts, m)
  }
  return m.get(sid) ?? 0
}

// A snowflake: the prompt cache went cold.
const SnowIcon = ({ size = 11 }: { size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
    <path d="M8 1.5v13M2.4 4.75l11.2 6.5M2.4 11.25l11.2-6.5M6.3 2.7L8 4.2l1.7-1.5M6.3 13.3L8 11.8l1.7 1.5" />
  </svg>
)

// A row names its folder, not its status: the critter shows the status. In a folder section the head names the folder.
// The agent and the model a session runs: its mark, and the model's short name.
function RowModel({ s }: { s: SessionMeta }) {
  const model = s.model ?? s.expectedModel
  return <span className="row-model"><AgentLogo id={s.provider ?? 'claude'} size={11} />{model && <span>{modelLabel(model)}</span>}<span className="row-sep">·</span></span>
}

function Row({ s, depth = 0, active, label, folder = true, onPointerDown, onMenu }: { s: SessionMeta; depth?: number; active: boolean; label?: string; folder?: boolean; onPointerDown?(e: React.PointerEvent): void; onMenu?(e: React.MouseEvent, items: MenuItem[]): void }) {
  const { sessions, artifacts } = useStore()
  const parent = sessions.find((x) => x.id === s.parentId)
  const made = artifactsOf(artifacts, s.id)
  const asks = sendAsksOf(sessions, s.id).length
  return (
    // A link to the session, so a Cmd+click or a middle click opens it in a new tab in the background, as the browser does.
    <a href={sessionUrl(s.id, s)} draggable={false} className={`row${active ? ' active' : ''}${s.unread ? ' unread' : ''}${alertOf(s) ? ' alert' : ''}${s.status === 'error' ? ' error' : ''}`} style={{ paddingLeft: 10 + depth * 16 }} onClick={(e) => { if (!newTab(e)) { e.preventDefault(); select(s.id) } }} onPointerDown={onPointerDown} onContextMenu={onMenu && ((e) => onMenu(e, rowItems(s)))}>
      <span className="critter"><Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={26} title={STATUS_LABEL[s.status]} child={!!s.parentId} review={!!s.pendingReviews} starred={s.starred} /><RemoteMark s={s} /></span>
      <span className="row-main">
        {/* A child session: a mark after its title; its parent's name on the mark. */}
        <span className="row-title">{label ?? s.title}{parent && <span className="row-child" data-tip={`Started by ${parent.title}`} data-tip-at="right" aria-label={`Started by ${parent.title}`}><ChildIcon size={11} /></span>}</span>
        {/* The text gets cut at the end when it is too long; the small icons after it stay. */}
        <span className="row-sub"><RowModel s={s} /><span className="row-sub-text">{[s.compacting && 'compacting', folder && nameOf(s.cwd), timeAgo(s.lastActivity).replace(/ ago$/, '')].filter(Boolean).join(' · ')}<SpendHint s={s} /></span><CacheHint s={s} />
          {made > 0 && <span className="row-icon row-artifacts" data-tip={made === 1 ? 'It worked on an artifact' : `It worked on ${made} artifacts`} data-tip-at="right"><ArtifactIcon size={11} /></span>}</span>
      </span>
      {!!s.pendingCritical && <span className="count critical" data-tip="Critical items" data-tip-at="right">{s.pendingCritical}</span>}
      {asks > 0 && <span className="count held" data-tip="Asks to send a message: it waits for your OK" data-tip-at="right">{asks}</span>}
      {s.kind === 'worker' && !s.archived && (
        <span className="row-close" role="button" title="Archive session" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void closeSession(s.id) }}><XIcon size={12} /></span>
      )}
    </a>
  )
}

// sub: a submenu, which opens at the right of its item.
export type MenuItem = { label: string; icon?: React.ReactNode; run(): unknown } | 'line' | { head: string } | { label: string; sub: MenuItem[] }
export type MenuAt = { x: number; y: number; items: MenuItem[] }

// What a right click on a session offers: read or unread, and a group to move it to.
function rowItems(s: SessionMeta): MenuItem[] {
  const machine = machineOf(s.id)
  const read: MenuItem = s.unread
    ? { label: 'Mark as read', run: () => api(`/api/sessions/${s.id}/seen`) }
    : { label: 'Mark as unread', run: () => api(`/api/sessions/${s.id}/unread`) }
  if (s.kind !== 'worker') return [read]
  // The groups of its own workspace.
  const mine = groupsOf(machine).filter((g) => groupWs(g) === wsOf(s))
  const groups = mine.filter((g) => g.id !== s.group)
  const star: MenuItem = { label: s.starred ? 'Remove star' : 'Star', run: () => api(`/api/sessions/${s.id}`, 'PATCH', { starred: !s.starred }) }
  const send = sendItems(s)
  const toGroup: MenuItem[] = [
    ...groups.map((g) => ({ label: g.name, run: () => moveToGroup(s, g.id) })),
    ...(wsOf(s) === currentWorkspace().id ? [{ label: 'New group', run: () => moveToGroup(s, newGroup(machine)) }] : []),
    ...(s.group && mine.some((g) => g.id === s.group) ? [{ label: 'No group', run: () => moveToGroup(s, NONE) }] : []),
  ]
  return [read, star, 'line', { head: 'Move to' },
    ...(toGroup.length ? [{ label: 'Group', sub: toGroup }] : []),
    ...(send.length ? [{ label: 'Workspace', sub: send }] : []),
  ]
}

// The menu a right click in the sidebar opens, where the pointer is.
export function CtxMenu({ at, onClose }: { at: MenuAt; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    document.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
      window.removeEventListener('blur', onClose)
      document.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])
  // Inside the window, however long the menu is.
  const [pos, setPos] = useState({ left: at.x, top: at.y })
  useEffect(() => {
    const r = box.current?.getBoundingClientRect()
    if (r) setPos({ left: Math.min(at.x, innerWidth - r.width - 6), top: Math.max(6, Math.min(at.y, innerHeight - r.height - 6)) })
  }, [at])
  // The open submenu: its item's index, and where it shows (at the item's right, or its left if
  // there is no room).
  const [sub, setSub] = useState<{ i: number; left: number; top: number } | null>(null)
  const subBox = useRef<HTMLDivElement>(null)
  const openSub = (i: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setSub({ i, left: r.right + 2, top: r.top - 5 })
  }
  useEffect(() => {
    const r = subBox.current?.getBoundingClientRect()
    if (!r || !sub) return
    const item = box.current?.querySelectorAll<HTMLElement>('[data-sub]')[0]?.getBoundingClientRect()
    const left = r.right > innerWidth - 6 && item ? box.current!.getBoundingClientRect().left - r.width - 2 : sub.left
    const top = Math.max(6, Math.min(sub.top, innerHeight - r.height - 6))
    if (left !== sub.left || top !== sub.top) setSub({ ...sub, left, top })
  }, [sub])
  const items = (list: MenuItem[], nested: boolean) => list.map((x, i) => x === 'line' ? <hr key={i} />
    : 'head' in x ? <div key={i} className="ctx-head">{x.head}</div>
    : 'sub' in x ? <button key={i} data-sub className={`ctx-sub-item${sub?.i === i ? ' on' : ''}`}
        onMouseEnter={(e) => openSub(i, e.currentTarget)} onClick={(e) => openSub(i, e.currentTarget)}>
        <span>{x.label}</span><ChevronIcon size={11} />
      </button>
    : <button key={i} className={x.icon ? 'menu-icon-item' : undefined} onMouseEnter={nested ? undefined : () => setSub(null)} onClick={() => { onClose(); void x.run() }}>{x.icon}{x.label}</button>)
  const open = sub && at.items[sub.i]
  return (
    <div className="menu ctx-menu" ref={box} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items(at.items, false)}
      {open && typeof open === 'object' && 'sub' in open && (
        <div className="menu ctx-menu ctx-sub" ref={subBox} style={{ left: sub.left, top: sub.top }}>{items(open.sub, true)}</div>
      )}
    </div>
  )
}

// A usage window in dollars at API prices, once the meter knows what a dollar uses:
// the meter's rate is the share of the limit one dollar uses, so the whole limit is 1 / rate.
// A limit close to used up: yellow from 80%, red from 90%.
const level = (used: number) => used >= 0.9 ? 'usage-bad' : used >= 0.8 ? 'usage-warn' : ''

// Each plan's limits, Claude's first, as each CLI reports them: the shares used (0–1) of its 5-hour,
// weekly or monthly (Copilot) window, and what you pay for it a month (Settings › Plan and cost;
// for another agent, the list price of its plan until you confirm one). Reports older than 8 days
// are left out.
type Plan = { id: ProviderId; five?: number; week?: number; month?: number; resets?: { fiveHour?: number; sevenDay?: number; month?: number }; plan?: string; usd: number | null; suggested?: boolean }
function plansOf(u: Usage, settings: Settings, claudeList: number | null): Plan[] {
  const out: Plan[] = []
  // Claude's: the price you saved, else the list price of the plan Claude Code is signed in to.
  if (u.fiveHour != null || u.sevenDay != null) out.push({ id: 'claude', five: u.fiveHour, week: u.sevenDay, usd: settings.plan?.usd ?? claudeList, suggested: !settings.plan && claudeList != null })
  for (const [id, l] of Object.entries(u.agents ?? {}) as [ProviderId, AgentLimits | undefined][]) {
    if (!l || Date.now() - l.at > 8 * 86_400_000 || (l.fiveHour == null && l.sevenDay == null && l.month == null)) continue
    const mine = settings.agentPlans?.[id], list = suggestedPrice(id, l.plan)
    out.push({ id, five: l.fiveHour, week: l.sevenDay, month: l.month, resets: l.resets, plan: l.plan, usd: mine?.usd ?? list, suggested: !mine && list != null })
  }
  return out
}
// A plan's share in the roll-up: its weekly window, else its monthly one (Copilot), else its 5-hour one.
const shareOf = (p: Plan) => p.week ?? p.month ?? p.five ?? 0

// The footer's limits: all plans as one number, each weighted by what you pay for it
// (shared/agentplans.ts), colored by the most used plan; a 5-hour share shows only when one is
// close to its limit. The tooltip has each plan.
function LimitsRollUp({ u, onClick }: { u: Usage; onClick(): void }) {
  const st = useStore()
  const c = useCosts()
  const plans = plansOf(u, st.settings, c?.plan?.usd ?? null), r = rollUp(plans.map((p) => ({ id: p.id, share: shareOf(p), usd: p.usd })))
  if (!r) return null
  const worst = Math.max(...plans.map(shareOf))
  const hot = plans.filter((p) => (p.five ?? 0) >= 0.8).sort((a, b) => b.five! - a.five!)[0]
  const label = plans.length === 1 ? (plans[0].week != null ? '7d ' : plans[0].month != null ? 'month ' : '5h ') : ''
  return (
    <div className="usage" data-pid="limits-rollup" data-tip={rollUpTip(plans, r)} onClick={onClick}>
      {plans.length > 1 && <span className="usage-logos">{plans.map((p) => <AgentLogo key={p.id} id={p.id} size={10} />)}</span>}
      <span className={level(worst)}>{label}{Math.round(r.share * 100)}%</span>
      {hot && <><span className="usage-dot">·</span><span className={level(hot.five!)}>5h {Math.round(hot.five! * 100)}%{plans.length > 1 ? ` ${PROVIDER_NAMES[hot.id].name}` : ''}</span></>}
    </div>
  )
}

function rollUpTip(plans: Plan[], r: { share: number; weighted: boolean }) {
  const at = (t?: number) => t ? `, resets ${new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const unpriced = plans.filter((p) => p.usd == null).map((p) => PROVIDER_NAMES[p.id].name)
  const free = plans.filter((p) => p.usd === 0).map((p) => PROVIDER_NAMES[p.id].name)
  const head = plans.length === 1 ? `You used ${pct(r.share)} of your ${plans[0].week != null ? 'weekly' : plans[0].month != null ? 'monthly' : '5-hour'} limit.`
    : r.weighted ? `Your plans together: ${pct(r.share)} used. Each plan counts by what you pay for it a month, so this is the share of the capacity you pay for that you used in the current windows.`
    : `The most used plan is at ${pct(r.share)}. Codinger weights the plans by what you pay for them, and knows no price yet.`
  const lines = plans.map((p) => {
    const parts = [
      p.week != null ? `weekly ${pct(p.week)}${at(p.resets?.sevenDay)}` : '',
      p.month != null ? `monthly ${pct(p.month)}${at(p.resets?.month)}` : '',
      p.five != null ? `5-hour ${pct(p.five)}${at(p.resets?.fiveHour)}` : '',
    ].filter(Boolean).join('; ')
    const price = p.usd == null ? 'No price yet' : `$${+p.usd.toFixed(2)} a month${p.suggested ? ' (list price, not confirmed)' : ''}`
    return `${PROVIDER_NAMES[p.id].name}${p.plan ? ` (${p.plan})` : ''}: ${parts}. ${price}.`
  })
  const notes = [
    unpriced.length ? `Not in the number: ${unpriced.join(', ')} (no price yet).` : '',
    free.length && plans.length > 1 ? `Free or trial plans add no weight: ${free.join(', ')}.` : '',
    'Set the prices in Settings › Plan and cost. Other agents count all use of their accounts, also outside Codinger.',
  ].filter(Boolean)
  return [head, lines.join('\n'), notes.join(' ')].join('\n\n')
}

// What the conversation has cost so far. Only a label: the session's own pill explains it.
function SpendHint({ s }: { s: SessionMeta }) {
  useStore()
  const x = spendOf(s)
  if (!x) return null
  return <span className="row-spend"> · {x.label}</span>
}

// A cache about to expire, or one that has expired with a lot in it.
function CacheHint({ s }: { s: SessionMeta }) {
  const c = cacheOf(s, useNow())
  if (c.left == null || s.status === 'working') return null
  if (c.blocked) return <span className="row-icon cache-hint cold" data-tip="Prompt cache expired. The next message re-caches the whole context" data-tip-at="right" aria-label="Cache expired"><SnowIcon /></span>
  if (!c.cold && c.left < (c.ttl >= 3_600_000 ? 10 : 2) * 60_000) return <span className="cache-hint soon" title="Prompt cache expires soon"> · cache {minutes(c.left)}</span>
  return null
}
