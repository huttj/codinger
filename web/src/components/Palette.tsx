// The command palette: ⌘K (Ctrl+K off a Mac) opens a search over the sessions (archived ones
// too), the artifacts with the local apps, the tasks, the files of the open session's folder and the folders of the
// sessions. Each type has its own tab, and All shows a few of each under a head. The tabs sit in
// a row of columns as wide as the palette, so one shows at a time, and a change of tab slides the
// row sideways. Each tab shows the most recent first, also for a query; a button changes a query's
// order to the best matches first. Down goes from the field into the results, and up from the
// first result goes back to the field. In the results, left and right change the tab; in the field
// they move the caret, but with the field empty they change the tab and go into the results. Tab
// changes the tab anywhere, and Enter opens the result marked (from the field, the first). On a
// phone, a fast circle drawn with one finger opens the palette.
// With Full search on (off at first; kept for next time), a query of three or more letters also
// searches the text of the transcripts (server/search.ts): a session found only there shows what it
// said, and its preview opens at that message.
// With Terminal on (off at first), Claude Code's conversations that are not in Codinger show with the
// sessions: yours from a terminal, and those that a program ran (claude -p, the Agent SDK).
// On a wide screen, with Preview on (off at first), a preview of the result marked shows at the right (PalPreview), with the places
// that match the query marked. Cmd+Enter or Shift+Enter (Ctrl+Enter off a Mac), a Cmd+click or a
// middle click opens a session, an app or an artifact in a new tab, and the palette stays open for more.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEscape } from '../escape.ts'
import type { Event, HistoryItem, SessionMeta, Task } from '../../../shared/types.ts'
import type { Artifact } from '../../../shared/artifacts.ts'
import { machineList } from '../store.ts'
import { api, newThingWs, fromArtifacts, changed, currentMachine, currentWorkspace, globalId, hasRemotes, workspaces, wsOf, labelOf, LOCAL, localId, machineOf, machineShown, media, select, showArchive, state, urlOf, useStore } from '../store.ts'
import { newTab, sessionUrl } from '../url.ts'
import { SessionPreview, centerIn, markHits } from './SessionPreview.tsx'
import { RemoteToggle } from './Sidebar.tsx'
import { fatigue, holdKeyboard, timeAgo } from '../util.ts'
import { onCircle } from '../../../shared/circle.ts'
import { plainFor } from '../../../shared/plainmd.ts'
import { Mascot } from './Mascot.tsx'
import { appEntriesOf, appUrl, ArtifactFrame, ArtifactIcon, openAppPage, openArtifact, useAppsOff, windowUrl, type AppEntry } from './Artifacts.tsx'
import { AppIcon, ArchiveBoxIcon, BestIcon, FolderIcon, PreviewIcon, PromptIcon, RecentIcon, SearchIcon, TextSearchIcon, TerminalIcon, XIcon } from './Icons.tsx'
import { StateMark, TasksDialog } from './TasksDialog.tsx'
import { NewSession } from './NewSession.tsx'
import { WsIcon } from './WorkspaceIcons.tsx'
import { iconOf } from './Workspaces.tsx'
import { FileTypeIcon, openFile } from './FileBrowser.tsx'
import { filesIn } from '../../../shared/files.ts'
import { baseName, dirName, ltr } from './FileView.tsx'
import { mfetch } from '../e2e.ts'

type Tab = 'all' | 'sessions' | 'artifacts' | 'tasks' | 'files' | 'folders'
const TABS: { id: Tab; label: string }[] = [
  // Folders next to Sessions: a folder is where sessions run, and a pick on one starts a session there.
  { id: 'all', label: 'All' }, { id: 'sessions', label: 'Sessions' }, { id: 'folders', label: 'Folders' },
  { id: 'artifacts', label: 'Artifacts' }, { id: 'tasks', label: 'Tasks' }, { id: 'files', label: 'Files' },
]
// How many of each type the All tab shows.
const ALL_MAX = 5
// How many rows a tab draws at first, and how many more it adds when you scroll near its end or move
// the mark near the last row drawn. All rows of all tabs (some 900, with a critter each) took most of
// the time to open the palette; the counts on the tabs still count them all.
const FIRST_ROWS = 30, MORE_ROWS = 100

type Folder = { cwd: string; machine: string; count: number; last: number }
// why: the field a query matched when the row does not show it ("Last reply: …"), shown in its place.
type Row = { key: string; why?: string } & (
  // seq: the message the search of the transcripts found, where its preview opens.
  | { kind: 'sessions'; s: SessionMeta; seq?: number }
  // A Claude Code conversation that is not in Codinger (one from a terminal): a pick brings it in.
  | { kind: 'history'; h: HistoryItem; machine: string }
  | { kind: 'apps'; x: AppEntry }
  | { kind: 'artifacts'; a: Artifact }
  | { kind: 'tasks'; t: Task }
  | { kind: 'files'; path: string }
  | { kind: 'folders'; f: Folder })


// How well text matches the query: lower is better, -1 is no match. The start of the text, then
// the start of a word, then anywhere; with fuzzy, last, its letters in order.
function score(text: string, q: string, fuzzy: boolean): number {
  if (!q) return 0
  const t = text.toLowerCase()
  if (t.startsWith(q)) return 0
  const at = t.indexOf(q)
  if (at > 0 && /[\s/._-]/.test(t[at - 1])) return 1
  if (at >= 0) return 2
  if (!fuzzy) return -1
  let i = 0
  for (const c of t) if (c === q[i]) i++
  return i === q.length ? 9 : -1
}
// The fields a result is searched by, in order of weight: its title, the line under it, then
// fields the row does not show, each with the name that shows when a query matches it.
type Field = [label: string, text: string | undefined]
// Each word of the query must match some field; the score adds up the best of each. The first
// field (a title) counts most and alone matches by its letters in order. A field the row does not
// show matches only at the start of a word, so a long one (a reply) does not match inside words.
function match(q: string, fields: Field[], fuzzy: boolean): { s: number; why?: string } | null {
  let total = 0, why: string | undefined
  for (const w of q.split(/\s+/).filter(Boolean)) {
    let top = -1, at = 0
    fields.forEach(([, t], i) => { let s = t ? score(t, w, fuzzy && i === 0) : -1; if (i >= 2 && s > 1) s = -1; if (s >= 0 && (top < 0 || s + i * 3 < top)) { top = s + i * 3; at = i } })
    if (top < 0) return null
    total += top
    if (at >= 2 && !why) why = `${fields[at][0]}: ${snippet(fields[at][0] === 'Last reply' ? plainFor(fields[at][1]!, [w]) : fields[at][1]!, w)}`
  }
  return { s: total, why }
}
// A short piece of a long text around where the word is, on one line.
function snippet(text: string, w: string): string {
  const t = text.replace(/\s+/g, ' ').trim(), at = Math.max(0, t.toLowerCase().indexOf(w))
  const from = Math.max(0, at - 30), to = Math.min(t.length, at + w.length + 50)
  return `${from > 0 ? '…' : ''}${t.slice(from, to)}${to < t.length ? '…' : ''}`
}
// The results that match, in the list's order (the most recent first), or with best, the best
// matches first. Only best matches a title by its letters in order: among the most recent first,
// such a weak match would sit above good ones.
function ranked<T>(list: T[], q: string, best: boolean, fields: (x: T) => Field[]): { x: T; why?: string }[] {
  if (!q) return list.map((x) => ({ x }))
  const found = list.flatMap((x, i) => { const m = match(q, fields(x), best); return m ? [{ x, i, ...m }] : [] })
  if (best) found.sort((a, b) => a.s - b.s || a.i - b.i)
  return found.map(({ x, why }) => ({ x, why }))
}

// What the search of the transcripts found in a session (server/search.ts).
type Found = { id: string; seq: number; snippet: string; count: number }
const wideQuery = matchMedia('(min-width: 1000px) and (pointer: fine)')

// The order of the results for a query: the most recent first, or the best matches first. Kept for next time.
const SORT_KEY = 'codinger.paletteSort'
// Whether the Sessions results leave out the archived sessions. Kept for next time.
const ARCHIVED_KEY = 'codinger.paletteHideArchived'
// Whether a query also searches the text of the transcripts. Kept for next time.
const CONTENTS_KEY = 'codinger.paletteContents'
const TERMINAL_KEY = 'codinger.paletteTerminal'
// Whether the preview of the result marked shows (on a wide screen). Off at first; kept for next time.
const PREVIEW_KEY = 'codinger.palettePreview'

export function Palette() {
  const [open, setOpen] = useState(false)
  // What a pick opens after the palette closes: a task in the Tasks dialog, or a new session in a folder.
  const [task, setTask] = useState<string | null>(null)
  const [newIn, setNewIn] = useState<Pick<Folder, 'cwd' | 'machine'> | null>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // ⌘O (Ctrl+O off a Mac): a new session. ⌘N belongs to the browser. Not over another dialog.
      if (e.key.toLowerCase() === 'o' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        if (document.querySelector('.modal-back:not(.pal-back)')) return
        setOpen(false)
        setNewIn({ cwd: '', machine: currentMachine() })
        return
      }
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      setOpen((o) => !o)
    }
    // The sidebar's search button, for a screen with no keyboard. On a phone the field mounts after
    // the tap, too late for iOS to bring up the keyboard: a hidden field takes the focus now (holdKeyboard).
    const show = () => { holdKeyboard(); setOpen(true) }
    document.addEventListener('keydown', key)
    window.addEventListener('codinger:palette', show)
    const stop = onCircle(show)
    // The same circle in an artifact's frame, which the artifact server's script tells of.
    const fromFrame = (e: MessageEvent) => {
      if (e.data?.codinger === 'palette' && fromArtifacts(e.origin)) setOpen(true)
    }
    window.addEventListener('message', fromFrame)
    return () => { document.removeEventListener('keydown', key); window.removeEventListener('codinger:palette', show); window.removeEventListener('message', fromFrame); stop() }
  }, [])
  return <>
    {open && <PaletteDialog onClose={() => setOpen(false)} onTask={setTask} onFolder={setNewIn} />}
    {task && <TasksDialog first={task} onClose={() => setTask(null)} />}
    {newIn && <NewSession cwd={newIn.cwd} machine={newIn.machine} onClose={() => setNewIn(null)} />}
  </>
}

// The files the agent wrote or edited and the files you attached, the one touched last first.
function recentFiles(events: Event[]): string[] {
  const out: string[] = []
  const add = (p: unknown) => { if (typeof p === 'string') out.push(p) }
  for (const e of events) {
    if (e.t === 'user') for (const p of e.parts) filesIn(p.text ?? '').forEach(add)
    else if (e.t === 'assistant') for (const b of e.blocks) if (b.type === 'tool_use' && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name)) add(b.input?.file_path ?? b.input?.notebook_path)
  }
  return [...new Set(out.reverse())]
}

// st.sessions is a new list on each read (store.ts joins the machines' lists), so the memo of the rows,
// keyed on it, ran on each draw: each key ranked every session and drew every row again. The store
// replaces a machine's list and never changes it in place, so this keeps one list while they stay the same.
function useAllSessions(): SessionMeta[] {
  const parts = machineList().map((m) => m.sessions)
  const ref = useRef<{ parts: SessionMeta[][]; all: SessionMeta[] } | null>(null)
  if (!ref.current || ref.current.parts.length !== parts.length || ref.current.parts.some((p, i) => p !== parts[i])) ref.current = { parts, all: parts.flat() }
  return ref.current.all
}

function PaletteDialog({ onClose, onTask, onFolder }: { onClose(): void; onTask(id: string): void; onFolder(f: Folder): void }) {
  useEscape(onClose)
  const st = useStore()
  const [q, setQ] = useState('')
  const [best, setBest] = useState(() => localStorage.getItem(SORT_KEY) === 'best')
  const sortBy = (on: boolean) => { setBest(on); localStorage.setItem(SORT_KEY, on ? 'best' : 'recent') }
  const [hideArchived, setHideArchived] = useState(() => localStorage.getItem(ARCHIVED_KEY) === '1')
  const hideBy = (on: boolean) => { setHideArchived(on); localStorage.setItem(ARCHIVED_KEY, on ? '1' : '0') }
  const [contents, setContents] = useState(() => localStorage.getItem(CONTENTS_KEY) === '1')
  const contentsBy = (on: boolean) => { setContents(on); localStorage.setItem(CONTENTS_KEY, on ? '1' : '0') }
  const [terminals, setTerminals] = useState(() => localStorage.getItem(TERMINAL_KEY) === '1')
  const terminalsBy = (on: boolean) => { setTerminals(on); localStorage.setItem(TERMINAL_KEY, on ? '1' : '0') }
  const [preview, setPreview] = useState(() => localStorage.getItem(PREVIEW_KEY) === '1')
  const previewBy = (on: boolean) => { setPreview(on); localStorage.setItem(PREVIEW_KEY, on ? '1' : '0') }
  const [tab, setTab] = useState<Tab>('all')
  // The result marked (-1: none), and whether the keys work in the results or in the field.
  const [active, setActive] = useState(-1)
  const [inList, setInList] = useState(false)
  const query = q.trim().toLowerCase()
  const allSessions = useAllSessions()
  const sel = allSessions.find((s) => s.id === st.selected && s.kind === 'worker')

  // The files: with no query, those the agent changed and those you attached; else a search of the folder.
  const [found, setFound] = useState<string[] | null>(null)
  useEffect(() => {
    if (!sel || !query) { setFound(null); return }
    let gone = false
    const t = setTimeout(() => void mfetch(media(`/api/sessions/${localId(sel.id)}/find?q=${encodeURIComponent(query)}`, machineOf(sel.id)))
      .then((r) => r.ok ? r.json() : []).then((r: string[]) => { if (!gone) setFound(r) }).catch(() => { if (!gone) setFound([]) }), 120)
    return () => { gone = true; clearTimeout(t) }
  }, [query, sel?.id])

  // The search of the transcripts, on each machine the sidebar shows; by the sessions' ids here.
  const [tx, setTx] = useState<Map<string, Found> | null>(null)
  useEffect(() => {
    if (query.length < 3 || !contents) { setTx(null); return }
    let gone = false
    const ms = Object.values(state.machines).filter((m) => m.connected && machineShown(m.name)).map((m) => m.name)
    const t = setTimeout(() => void Promise.all(ms.map((m) => mfetch(urlOf(`/api/search?q=${encodeURIComponent(query)}`, m))
      .then((r) => r.ok ? r.json() : []).then((l: Found[]) => l.map((f) => [globalId(m, f.id), f] as const)).catch(() => [])))
      .then((all) => { if (!gone) setTx(new Map(all.flat())) }), 200)
    return () => { gone = true; clearTimeout(t) }
  }, [query, contents])

  // Claude Code's conversations on the current machine that are not in Codinger: with the sessions,
  // tagged "Terminal" or "Program", when Terminal is on.
  const [history, setHistory] = useState<{ items: HistoryItem[]; machine: string } | null>(null)
  useEffect(() => {
    const machine = currentMachine()
    let gone = false
    void mfetch(urlOf('/api/history', machine)).then((r) => r.ok ? r.json() : []).then((items: HistoryItem[]) => { if (!gone) setHistory({ items: items.filter((h) => !h.codingerId), machine }) }).catch(() => {})
    return () => { gone = true }
  }, [])

  // The local apps of all workspaces, open and closed, as the Artifacts page lists them.
  const appList = useMemo(() => appEntriesOf(allSessions.filter((s) => machineShown(machineOf(s.id)))), [allSessions, st.remoteShown, st.workspace])
  useAppsOff(appList)

  const rows = useMemo(() => {
    // Only the sessions of the machines the sidebar shows (store.ts: machineShown).
    const workers = allSessions.filter((s) => s.kind === 'worker' && machineShown(machineOf(s.id)))
    // On a machine's own page, its own sessions and folders come before the other machines' ones.
    const away = (machine: string) => hasRemotes() && machine !== LOCAL ? 1 : 0
    const byId = new Map(workers.map((s) => [s.id, s]))
    const groupOf = (s: SessionMeta) => st.machines[machineOf(s.id)]?.settings.groups?.find((g) => g.id === s.group)?.name
    const titles = (sids: Iterable<string>) => [...new Set([...sids].map((id) => byId.get(id)?.title).filter(Boolean))].join(', ')
    // Each tab lists the most recent first, and a query keeps that order unless you pick Best match.
    const sessions = ranked(workers.filter((s) => !hideArchived || !s.archived).sort((a, b) => b.lastActivity - a.lastActivity), query, best, (s) => [
      ['', s.title], ['', s.cwd], ['Group', groupOf(s)], ['Sub-task of', s.parentId ? byId.get(s.parentId)?.title : undefined],
      ['Model', s.model ?? s.expectedModel], ['Machine', machineOf(s.id) ? labelOf(machineOf(s.id)) : undefined],
      ['Last reply', s.lastText], ['Id', query.length >= 4 ? localId(s.id) : undefined],
    ])
    // The sessions found only in their transcripts come after the others (with Best match), each with what it said.
    if (query && tx) {
      const shown = new Set(sessions.map(({ x }) => x.id))
      sessions.push(...workers.filter((s) => (!hideArchived || !s.archived) && !shown.has(s.id) && tx.has(s.id)).sort((a, b) => b.lastActivity - a.lastActivity)
        .map((s) => ({ x: s, why: `${tx.get(s.id)!.count > 1 ? `In ${tx.get(s.id)!.count} messages` : 'In a message'}: ${tx.get(s.id)!.snippet}` })))
    }
    // The apps are in one list with the artifacts, each at the time it was opened.
    const arts = ranked<AppEntry | Artifact>([...appList.filter(({ a }) => !hideArchived || !a.archived), ...st.artifacts.filter((a) => machineShown(machineOf(a.name)))]
      .sort((x, y) => ('s' in y ? y.a.ts : y.mtime) - ('s' in x ? x.a.ts : x.mtime)), query, best, (x) => {
      if ('s' in x) return [
        ['', x.a.name], ['', x.a.reason], ['Port', String(x.a.port)], ['Opened by', x.s.title], ['Machine', machineOf(x.s.id) ? labelOf(machineOf(x.s.id)) : undefined],
        ['Folder', x.a.start?.cwd ?? x.s.cwd], ['Start command', x.a.start?.command],
      ]
      const made = new Set([...(x.created ? [x.created] : []), ...x.edits].map((e) => e.sid))
      return [
        ['', x.title], ['', x.description], ['Folder', localId(x.name)], ['Made in', titles(made)], ['Machine', machineOf(x.name) ? labelOf(machineOf(x.name)) : undefined],
        ['Made in', [...made].map((id) => byId.get(id)?.cwd).filter(Boolean).join(', ')], ['Published', x.published?.url],
      ]
    })
    // A running task is active now, so it counts as the most recent.
    const tasks = ranked(st.tasks.filter((t) => machineShown(machineOf(t.id))).sort((a, b) => Number(!!a.ended) - Number(!!b.ended) || (b.ended ?? b.started) - (a.ended ?? a.started)), query, best, (t) => [
      ['', t.title], ['', t.command], ['Folder', t.cwd], ['Session', byId.get(t.sid)?.title], ['Machine', machineOf(t.id) ? labelOf(machineOf(t.id)) : undefined],
    ])
    const byDir = new Map<string, Folder & { sids: string[] }>()
    for (const s of workers) {
      const k = `${machineOf(s.id)}\n${s.cwd}`
      const f = byDir.get(k) ?? { cwd: s.cwd, machine: machineOf(s.id), count: 0, last: 0, sids: [] }
      f.count++; f.last = Math.max(f.last, s.lastActivity); f.sids.push(s.id)
      byDir.set(k, f)
    }
    const folders = ranked([...byDir.values()].sort((a, b) => b.last - a.last), query, best, (f) => [
      ['', baseName(f.cwd)], ['', f.cwd], ['Group', [...new Set(f.sids.map((id) => groupOf(byId.get(id)!)).filter(Boolean))].join(', ')],
      ['Sessions', titles(f.sids)],
    ])
    const files = !sel ? [] : query ? found ?? [] : recentFiles(st.events[sel.id] ?? [])
    const terminal = ranked(terminals && history && machineShown(history.machine) ? history.items : [], query, best, (h) => [['', h.title], ['', h.cwd], ['First prompt', h.firstPrompt], ['Last prompt', h.lastPrompt]])
    // Codinger's sessions and the terminal ones together, the most recent first (best matches: Codinger's first).
    const when = (r: Row) => r.kind === 'sessions' ? r.s.lastActivity : r.kind === 'history' ? r.h.mtime : 0
    const both = [
      ...sessions.map(({ x: s, why }): Row => ({ kind: 'sessions', key: s.id, s, why, seq: query ? tx?.get(s.id)?.seq : undefined })),
      ...terminal.map(({ x: h, why }): Row => ({ kind: 'history', key: `h:${h.id}`, h, machine: history!.machine, why })),
    ]
    if (!best || !query) both.sort((a, b) => when(b) - when(a))
    const machineOfRow = (r: Row) => r.kind === 'sessions' ? machineOf(r.s.id) : r.kind === 'history' ? r.machine : LOCAL
    both.sort((a, b) => away(machineOfRow(a)) - away(machineOfRow(b)))
    return {
      sessions: both,
      artifacts: arts.map(({ x, why }): Row => 's' in x ? { kind: 'apps', key: x.a.id, x, why } : { kind: 'artifacts', key: x.name, a: x, why }),
      tasks: tasks.map(({ x: t, why }): Row => ({ kind: 'tasks', key: t.id, t, why })),
      files: files.map((p): Row => ({ kind: 'files', key: p, path: p })),
      folders: folders.sort((a, b) => away(a.x.machine) - away(b.x.machine)).map(({ x: f, why }): Row => ({ kind: 'folders', key: `${f.machine}\n${f.cwd}`, f, why })),
    }
  }, [allSessions, appList, st.artifacts, st.tasks, st.events, query, best, hideArchived, found, sel?.id, terminals, history, st.remoteShown, st.workspace, tx])
  // The rows of a tab, in the order the keys move through them.
  const rowsOf = (t: Tab): Row[] => t === 'all' ? TABS.slice(1).flatMap((x) => rows[x.id as Exclude<Tab, 'all'>].slice(0, ALL_MAX)) : rows[t]
  const list = rowsOf(tab)
  useEffect(() => setActive(inList ? 0 : -1), [query, tab])

  // How many rows each tab draws (FIRST_ROWS at first). A new query starts again from the first rows.
  const [drawn, setDrawn] = useState<Partial<Record<Tab, number>>>({})
  const drawnOf = (t: Tab) => drawn[t] ?? FIRST_ROWS
  const drawMore = (t: Tab) => { if (rowsOf(t).length > drawnOf(t)) setDrawn((d) => ({ ...d, [t]: (d[t] ?? FIRST_ROWS) + MORE_ROWS })) }
  useEffect(() => setDrawn({}), [query])
  useEffect(() => { if (tab !== 'all' && active >= drawnOf(tab) - 5) drawMore(tab) }, [active, tab])
  const nearEnd = (t: Tab) => (e: React.UIEvent<HTMLDivElement>) => {
    const c = e.currentTarget
    if (c.scrollTop + c.clientHeight > c.scrollHeight - 600) drawMore(t)
  }
  // A tall window can show all the rows drawn, with nothing to scroll: then it draws more at once.
  useEffect(() => {
    const c = body.current?.querySelector<HTMLElement>('.pal-col.on')
    if (c && tab !== 'all' && c.scrollHeight - c.clientHeight < 600) drawMore(tab)
  })

  const pick = (r: Row) => {
    onClose()
    if (r.kind === 'sessions') {
      // An archived session shows with the archived list beside it, so the sidebar marks it.
      if (!!r.s.archived !== state.showArchived) showArchive(!!r.s.archived)
      select(r.s.id)
    } else if (r.kind === 'history') {
      // Into Codinger with its transcript, in the workspace on view.
      const ws = newThingWs()
      void api<SessionMeta>(`/api/history/${r.h.id}/resume`, 'POST', undefined, r.machine).then(async (m) => {
        const id = globalId(r.machine, m.id)
        if (ws !== 'main') await api(`/api/sessions/${id}`, 'PATCH', { workspace: ws })
        select(id)
      })
    } else if (r.kind === 'apps') openAppPage(r.x)
    else if (r.kind === 'artifacts') openArtifact(r.a.name)
    else if (r.kind === 'tasks') onTask(r.t.id)
    else if (r.kind === 'files' && sel) {
      state.page = null; state.sideOpen = false
      openFile(sel.id, r.path)
    } else if (r.kind === 'folders') onFolder(r.f)
  }

  // A session, an app or an artifact in a new tab; the palette stays open, to open more. Other results open here.
  const pickInTab = (r: Row) => {
    if (r.kind === 'sessions') window.open(sessionUrl(r.s.id), '_blank', 'noopener')
    else if (r.kind === 'apps') window.open(appUrl(r.x.a.id), '_blank', 'noopener')
    else if (r.kind === 'artifacts') window.open(windowUrl(r.a.name), '_blank', 'noopener')
    else pick(r)
  }

  // The tabs go round: right from the last tab goes to the first, and left from the first to the
  // last. The row has a copy of the last tab before the first and a copy of the first after the
  // last, so the row slides on into the copy (slot), then moves to the real tab with no slide (jump).
  // A drag past an end shows the copy too.
  const [jump, setJump] = useState(false)
  const [slot, setSlot] = useState<number | null>(null)
  const snap = useRef(0)
  const move = (d: number) => {
    const i = TABS.findIndex((x) => x.id === tab), n = i + d
    const round = n < 0 || n >= TABS.length
    clearTimeout(snap.current)
    setJump(false)
    setTab(TABS[(n + TABS.length) % TABS.length].id)
    if (!round || matchMedia('(prefers-reduced-motion: reduce)').matches) { setSlot(null); return }
    setSlot(n < 0 ? 0 : TABS.length + 1)
    snap.current = window.setTimeout(() => { setJump(true); setSlot(null) }, 240)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.shiftKey) && !e.altKey) {
      e.preventDefault()
      const r = list[active] ?? list[0]
      if (r) pickInTab(r)
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!list.length) return
      if (!inList) { setInList(true); setActive((a) => Math.max(0, a)) }
      else setActive((a) => Math.min(list.length - 1, a + 1))
    } else if (e.key === 'ArrowUp' && inList) {
      e.preventDefault()
      if (active <= 0) { setInList(false); setActive(-1) }
      else setActive(active - 1)
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (inList || !q) && !e.shiftKey) {
      e.preventDefault(); move(e.key === 'ArrowRight' ? 1 : -1)
      if (!inList) { setInList(true); setActive(0) }
    } else if (e.key === 'Tab') {
      e.preventDefault(); move(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const r = list[active] ?? list[0]
      if (r) pick(r)
    }
  }

  // On a touch screen only the list scrolls, never the page under the palette. A move on the list
  // scrolls it until it reaches an end, then stops there; a move sideways on the tabs scrolls them;
  // any other move does nothing. And with the keyboard up, the palette fills the part of the screen
  // above it (visualViewport), so iOS does not pan the page to show the field.
  const back = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = back.current, vv = window.visualViewport
    if (!el || !matchMedia('(pointer: coarse)').matches) return
    const fit = () => {
      if (!vv) return
      el.style.top = `${vv.offsetTop}px`; el.style.height = `${vv.height}px`; el.style.bottom = 'auto'
    }
    fit()
    vv?.addEventListener('resize', fit)
    vv?.addEventListener('scroll', fit)
    let last: { x: number; y: number } | null = null
    const start = (e: TouchEvent) => { last = { x: e.touches[0].clientX, y: e.touches[0].clientY } }
    const move = (e: TouchEvent) => {
      const t = e.touches[0]
      const dx = t.clientX - (last?.x ?? t.clientX), dy = t.clientY - (last?.y ?? t.clientY)
      last = { x: t.clientX, y: t.clientY }
      const at = e.target as Element, col = at.closest<HTMLElement>('.pal-col')
      if (col && Math.abs(dy) >= Math.abs(dx)) {
        const top = col.scrollTop <= 0, end = col.scrollTop + col.clientHeight >= col.scrollHeight - 1
        if ((dy > 0 && top) || (dy < 0 && end)) e.preventDefault()
        return
      }
      if (at.closest('.pal-tabs') && Math.abs(dx) > Math.abs(dy)) return
      e.preventDefault()
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    return () => {
      vv?.removeEventListener('resize', fit); vv?.removeEventListener('scroll', fit)
      el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move)
    }
  }, [])

  // The width of one tab's column: the palette's.
  const body = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => setW(body.current?.clientWidth ?? 0))
    if (body.current) ro.observe(body.current)
    return () => ro.disconnect()
  }, [])
  const col = w
  const at = TABS.findIndex((x) => x.id === tab)

  // On a touch screen a drag sideways on the results moves the row of tabs under the finger. Let go
  // past a quarter of the width, or with a flick, and it goes on to the next tab (round, as the keys
  // do); else it goes back. A drag up or down scrolls the list as before (touch-action: pan-y).
  // The touches stop here, so the page's own (a pull of the sidebar, a circle) do not see them.
  const drag = useRef<{ x0: number; y0: number; x: number; t: number; v: number; side: boolean | null } | null>(null)
  const [dx, setDx] = useState<number | null>(null)
  const touch = {
    onTouchStart: (e: React.TouchEvent) => {
      e.stopPropagation()
      const p = e.touches[0]
      drag.current = e.touches.length === 1 ? { x0: p.clientX, y0: p.clientY, x: p.clientX, t: e.timeStamp, v: 0, side: null } : null
    },
    onTouchMove: (e: React.TouchEvent) => {
      e.stopPropagation()
      const d = drag.current, p = e.touches[0]
      if (!d || e.touches.length !== 1) return
      const ddx = p.clientX - d.x0, ddy = p.clientY - d.y0
      if (d.side === null) {
        if (Math.abs(ddx) < 10 && Math.abs(ddy) < 10) return
        d.side = Math.abs(ddx) > Math.abs(ddy)
      }
      if (!d.side) return
      // The speed in px/ms, smoothed over the last moves.
      const dt = e.timeStamp - d.t
      if (dt > 0) d.v = 0.6 * (p.clientX - d.x) / dt + 0.4 * d.v
      d.x = p.clientX; d.t = e.timeStamp
      setDx(ddx)
    },
    onTouchEnd: (e: React.TouchEvent) => {
      e.stopPropagation()
      const d = drag.current
      drag.current = null
      if (!d?.side) return
      const off = d.x - d.x0, v = e.timeStamp - d.t < 100 ? d.v : 0  // a finger that stopped before it let go has no flick
      const go = off < -col / 4 || v < -0.3 ? 1 : off > col / 4 || v > 0.3 ? -1 : 0
      if (go && e.type === 'touchend') move(go)
      else setJump(false)
      setDx(null)
    },
  }

  // The marked row stays in view in its column, and the current tab in the bar of tabs. Not with
  // scrollIntoView, which would also scroll the row of columns sideways.
  const tabs = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const r = body.current?.querySelector<HTMLElement>(`.pal-col.on .pal-row[data-i="${active}"]`), c = r?.parentElement?.closest<HTMLElement>('.pal-col')
    if (r && c) {
      // The column is positioned, so offsetTop counts from its top; the first row keeps its section's head in view.
      const top = r.offsetTop - (active === 0 && r.closest('.pal-section') ? 30 : 6), end = r.offsetTop + r.offsetHeight + 6
      if (top < c.scrollTop) c.scrollTop = top
      else if (end > c.scrollTop + c.clientHeight) c.scrollTop = end - c.clientHeight
    }
    const t = tabs.current?.querySelector<HTMLElement>('.pal-tab.on'), bar = tabs.current
    if (t && bar) {
      if (t.offsetLeft - bar.offsetLeft < bar.scrollLeft) bar.scrollLeft = t.offsetLeft - bar.offsetLeft - 10
      else if (t.offsetLeft - bar.offsetLeft + t.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = t.offsetLeft - bar.offsetLeft + t.offsetWidth + 10 - bar.clientWidth
    }
  }, [active, tab])

  // A preview at the right, on a wide screen with a mouse.
  const [wide, setWide] = useState(wideQuery.matches)
  useEffect(() => {
    const f = () => setWide(wideQuery.matches)
    wideQuery.addEventListener('change', f)
    return () => wideQuery.removeEventListener('change', f)
  }, [])

  const count = (t: Tab) => t === 'all' ? null : rows[t].length
  const home = (p: string) => st.home && p.startsWith(st.home) ? '~' + p.slice(st.home.length) : p

  // The line under a title: what the query matched, if the row does not show it, else its own.
  // The rows are memoized (PalRow): a move of the mark draws only the two rows it leaves and reaches,
  // not all of them (with some hundred sessions, a draw of every row took most of the time of a key).
  // act: what a row calls, always the latest, so the rows need not draw again when these change.
  const act = useRef({ pick, pickInTab, setActive, active })
  act.current = { pick, pickInTab, setActive, active }
  const row = (r: Row, i: number, on: boolean) => <PalRow key={`${r.kind}:${r.key}`} r={r} i={i} on={on} marked={on && i === active} query={query} home={st.home} selCwd={sel?.cwd} act={act} />

  // What a tab with no rows says.
  const none = (t: Tab) => t === 'files' && !sel ? 'Open a session to search the files in its folder.'
    : t === 'files' && !query ? 'Type to search the files in this session’s folder.'
    : t === 'files' && found === null ? 'Searching…'
    : query ? 'Nothing matches.' : `No ${TABS.find((x) => x.id === t)!.label.toLowerCase()} yet.`

  // copy: one of the two copies at the ends of the row, never the current column.
  const column = (t: Tab, copy = false) => {
    const on = t === tab && !copy
    let content: React.ReactNode
    if (t === 'all') {
      let n = 0
      const parts = TABS.slice(1).map((x) => {
        const shown = rows[x.id as Exclude<Tab, 'all'>].slice(0, ALL_MAX)
        if (!shown.length) return null
        const start = n
        n += shown.length
        const more = rows[x.id as Exclude<Tab, 'all'>].length - shown.length
        return (
          <div key={x.id} className="pal-section">
            <button className="pal-section-head" tabIndex={-1} onClick={() => { setJump(false); setTab(x.id) }}>
              <span>{x.label}</span>{more > 0 && <span className="pal-more">{more} more</span>}
            </button>
            {shown.map((r, j) => row(r, start + j, on))}
          </div>
        )
      }).filter(Boolean)
      content = parts.length ? parts : <div className="pal-none muted">{query ? 'Nothing matches.' : 'Nothing here yet.'}</div>
    } else {
      const rs = rowsOf(t)
      content = rs.length ? rs.slice(0, drawnOf(t)).map((r, j) => row(r, j, on)) : <div className="pal-none muted">{none(t)}</div>
    }
    return (
      <div key={copy ? `copy-${t}` : t} className={`pal-col${on ? ' on' : ''}`} style={{ width: col }} aria-hidden={!on} onScroll={t === 'all' || copy ? undefined : nearEnd(t)}>
        {content}
      </div>
    )
  }

  return (
    <div className="modal-back pal-back" ref={back} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      {/* A click outside the field keeps the focus in it, so the keys always work. */}
      <div className={`modal palette${inList ? ' in-list' : ''}${wide && preview ? ' with-preview' : ''}`} data-pid="palette" onMouseDown={(e) => { if (!(e.target as Element).closest('input')) e.preventDefault() }}>
        <div className="pal-search">
          <SearchIcon size={15} />
          <input autoFocus value={q} placeholder="Search everything" data-pid="palette-search"
            onChange={(e) => { setQ(e.target.value); setInList(false) }} onKeyDown={onKey} spellCheck={false} autoComplete="off" />
          {/* Only a query has an order to change: with none, every tab shows the most recent first. */}
          {query && <button className="pal-sort" data-pid="palette-sort" aria-label={best ? 'Best match' : 'Most recent'} onClick={() => sortBy(!best)}>
            {best ? <BestIcon size={13} /> : <RecentIcon size={13} />}<span className="pal-label">{best ? 'Best match' : 'Most recent'}</span></button>}
          <PalToggle on={contents} set={contentsBy} pid="palette-contents" icon={<TextSearchIcon size={13} />} label="Full search" />
          {wide && <PalToggle on={preview} set={previewBy} pid="palette-preview-toggle" icon={<PreviewIcon size={13} />} label="Preview" />}
          <PalToggle on={terminals} set={terminalsBy} pid="palette-terminal" icon={<PromptIcon size={13} />} label="Terminal" />
          <PalToggle on={!hideArchived} set={(on) => hideBy(!on)} pid="palette-archived" icon={<ArchiveBoxIcon size={13} />} label="Archived" />
          {hasRemotes() && <RemoteToggle labeled />}
          {/* On a phone the palette fills the screen, with no Esc key and nothing outside it to tap. */}
          <button className="icon-btn pal-close" aria-label="Close" onClick={onClose}><XIcon size={16} /></button>
        </div>
        <div className="pal-split">
        <div className="pal-left">
        <div className="pal-tabs" ref={tabs} role="tablist" data-pid="palette-tabs">
          {TABS.map((x) => (
            <button key={x.id} role="tab" aria-selected={x.id === tab} className={`pal-tab${x.id === tab ? ' on' : ''}`} tabIndex={-1} onClick={() => { setJump(false); setTab(x.id) }}>
              {x.label}{count(x.id) != null && <span className="pal-count">{count(x.id)}</span>}
            </button>
          ))}
        </div>
        <div className="pal-body" ref={body} {...touch} onTouchCancel={touch.onTouchEnd}>
          <div className={`pal-track${jump || dx !== null ? ' jump' : ''}`} style={{ transform: `translateX(${-(slot ?? at + 1) * col + (dx ?? 0)}px)` }}>
            {w > 0 && <>
              {column(TABS[TABS.length - 1].id, true)}
              {TABS.map((x) => column(x.id))}
              {column(TABS[0].id, true)}
            </>}
          </div>
        </div>
        </div>
        {/* Without Full search, the preview does not search the transcript either: it shows the last messages. */}
        {wide && preview && <PalPreview r={list[active] ?? list[0]} q={query} contents={contents} sel={sel} />}
        </div>
      </div>
    </div>
  )
}

// A button of the head. Where the palette is narrow, only its icon shows (.pal-label).
function PalToggle({ on, set, pid, icon, label }: { on: boolean; set(on: boolean): void; pid: string; icon: React.ReactNode; label: string }) {
  return <button className={`pal-sort pal-toggle${on ? ' on' : ''}`} data-pid={pid} aria-pressed={on} aria-label={label} onClick={() => set(!on)}>{icon}<span className="pal-label">{label}</span></button>
}

// A session's time, and under it the name of its workspace if that is not the one on view.
function SessionWhen({ s }: { s: SessionMeta }) {
  const ws = wsOf(s)
  const w = ws !== currentWorkspace().id ? workspaces().find((x) => x.id === ws) : undefined
  if (!w) return <>{timeAgo(s.lastActivity)}</>
  return <span className="pal-when"><span>{timeAgo(s.lastActivity)}</span><span className="pal-ws"><WsIcon name={iconOf(w)} size={11} /><span>{w.name}</span></span></span>
}

type Act = React.RefObject<{ pick(r: Row): void; pickInTab(r: Row): void; setActive(i: number): void; active: number }>
// One result. Memoized: it draws again only when its result, its mark or the query changes.
const PalRow = memo(function PalRow({ r, i, on, marked, query, home: homeDir, selCwd, act }: { r: Row; i: number; on: boolean; marked: boolean; query: string; home: string; selCwd?: string; act: Act }) {
  const home = (p: string) => homeDir && p.startsWith(homeDir) ? '~' + p.slice(homeDir.length) : p
  const rel = (p: string) => selCwd && p.startsWith(selCwd + '/') ? p.slice(selCwd.length + 1) : home(p)
  // The line under a title: what the query matched, if the row does not show it, else its own.
  const sub = (r: Row, own?: string) => r.why ? <span className="pal-sub pal-why">{withMarks(r.why, query)}</span> : own ? <span className="pal-sub">{own}</span> : null
  const props = {
    'data-i': i,
    className: `pal-row${marked ? ' active' : ''}`,
    onMouseMove: on ? () => { if (i !== act.current.active) act.current.setActive(i) } : undefined,
    // A session, an app or an artifact is a link: a Cmd+click or a middle click opens it in a new tab in the
    // background, as the browser does. Cmd+Enter cannot: a script opens a tab only in front.
    onClick: (e: React.MouseEvent) => { if (newTab(e) && (r.kind === 'sessions' || r.kind === 'apps' || r.kind === 'artifacts')) return; e.preventDefault(); if (newTab(e)) act.current.pickInTab(r); else act.current.pick(r) },
  }
    switch (r.kind) {
    case 'sessions': return (
      <a {...props} href={sessionUrl(r.s.id, r.s)} draggable={false}>
        <Mascot status={r.s.status} look={r.s.look} fatigue={fatigue(r.s.context.used, r.s.context.window)} size={18} child={!!r.s.parentId} starred={r.s.starred} />
        <span className="pal-main"><span className="pal-title">{r.s.title}</span>{sub(r, ltr(home(r.s.cwd)))}</span>
        <span className="pal-meta">{r.s.archived && <span className="pal-tag">Archived</span>}<SessionWhen s={r.s} /></span>
      </a>
    )
    case 'history': return (
      <button {...props}>
        <span className="pal-icon"><TerminalIcon size={15} /></span>
        <span className="pal-main"><span className="pal-title">{r.h.title}</span>{sub(r, ltr(home(r.h.cwd)))}</span>
        <span className="pal-meta"><span className="pal-tag">{r.h.script ? 'Program' : 'Terminal'}</span>{timeAgo(r.h.mtime)}</span>
      </button>
    )
    case 'apps': {
      const { s, a } = r.x, off = a.archived ? 'Archived' : a.state !== 'open' ? 'Closed' : a.off ? 'Stopped' : ''
      return (
        <a {...props} href={appUrl(a.id)} draggable={false}>
          <span className="pal-icon"><AppIcon size={15} /></span>
          <span className="pal-main"><span className="pal-title">{a.name}</span>{sub(r, a.reason)}</span>
          <span className="pal-meta">{off && <span className="pal-tag">{off}</span>}{machineOf(s.id) && <span className="pal-tag">{labelOf(machineOf(s.id))}</span>}{timeAgo(a.ts)}</span>
        </a>
      )
    }
    case 'artifacts': return (
      <a {...props} href={windowUrl(r.a.name)} draggable={false}>
        <span className="pal-icon"><ArtifactIcon size={15} /></span>
        <span className="pal-main"><span className="pal-title">{r.a.title || r.a.name}</span>{sub(r, r.a.description)}</span>
        <span className="pal-meta">{machineOf(r.a.name) && <span className="pal-tag">{labelOf(machineOf(r.a.name))}</span>}{timeAgo(r.a.mtime)}</span>
      </a>
    )
    case 'tasks': return (
      <button {...props}>
        <span className="pal-icon"><TerminalIcon size={15} /></span>
        <span className="pal-main"><span className="pal-title">{r.t.title}</span>{r.why ? sub(r) : <span className="pal-sub mono">{r.t.command}</span>}</span>
        <span className="pal-meta">{machineOf(r.t.id) && <span className="pal-tag">{labelOf(machineOf(r.t.id))}</span>}<StateMark t={r.t} /></span>
      </button>
    )
    case 'files': return (
      <button {...props}>
        <span className="pal-icon"><FileTypeIcon name={r.path} /></span>
        <span className="pal-main"><span className="pal-title">{baseName(r.path)}</span><span className="pal-sub">{ltr(dirName(rel(r.path)) || '.')}</span></span>
      </button>
    )
    case 'folders': return (
      <button {...props}>
        <span className="pal-icon"><FolderIcon size={15} /></span>
        <span className="pal-main"><span className="pal-title">{baseName(r.f.cwd)}</span>{sub(r, ltr(home(r.f.cwd)))}</span>
        <span className="pal-meta">{r.f.machine && <span className="pal-tag">{r.f.machine}</span>}{r.f.count} {r.f.count === 1 ? 'session' : 'sessions'}</span>
      </button>
    )
  }
})

// A line of text with each place that matches the query in a <mark>: the whole query, else each word.
function withMarks(text: string, q: string): React.ReactNode {
  const low = text.toLowerCase(), phrase = q.trim().toLowerCase()
  const terms = !phrase ? [] : low.includes(phrase) ? [phrase] : phrase.split(/\s+/).filter((w) => w.length >= 2)
  if (!terms.length) return text
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return text.split(re).map((part, i) => i % 2 ? <mark key={i} className="pv-mark">{part}</mark> : part)
}

// Wait a moment before a heavy preview (a page, a file) loads, so arrows held down do not load each one.
function useSettled<T>(v: T, ms = 220): T {
  const [x, setX] = useState(v)
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t) }, [v])
  return x
}

// The preview at the right of the palette, of the result marked (or the first one).
function PalPreview({ r, q, contents, sel }: { r: Row | undefined; q: string; contents: boolean; sel: SessionMeta | undefined }) {
  const key = r ? `${r.kind}:${r.key}` : ''
  const settled = useSettled(key)
  let content: React.ReactNode = <div className="pv-none muted">Nothing to show.</div>
  if (r?.kind === 'sessions') content = <SessionPreview s={r.s} q={contents ? q : ''} seq={r.seq} />
  else if (r?.kind === 'history') content = <HistoryPreview h={r.h} q={q} />
  else if (r?.kind === 'folders') content = <FolderPreview f={r.f} />
  else if (r?.kind === 'apps') content = (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><AppIcon size={18} /></span><div className="pv-names">
        <div className="pv-title">{r.x.a.name}</div>
        {r.x.a.reason && <div className="pv-sub pv-wrap">{withMarks(r.x.a.reason, q)}</div>}
      </div></div>
      {settled === key ? <ArtifactFrame target={{ app: r.x.a.id }} /> : <div className="pv-body" />}
    </div>
  )
  else if (r?.kind === 'artifacts') content = (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><ArtifactIcon size={18} /></span><div className="pv-names">
        <div className="pv-title">{r.a.title || r.a.name}</div>
        {r.a.description && <div className="pv-sub pv-wrap">{withMarks(r.a.description, q)}</div>}
      </div></div>
      {settled === key ? <ArtifactFrame target={{ artifact: r.a.name }} /> : <div className="pv-body" />}
    </div>
  )
  else if (r?.kind === 'tasks') content = settled === key ? <TaskPreview t={r.t} q={q} /> : <div className="pv" />
  else if (r?.kind === 'files' && sel) content = settled === key ? <FilePreview sid={sel.id} path={r.path} q={q} /> : <div className="pv" />
  return <div className="pal-preview" data-pid="palette-preview">{content}</div>
}

function HistoryPreview({ h, q }: { h: HistoryItem; q: string }) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { const m = body.current && markHits(body.current, q); if (m) centerIn(body.current!, m) }, [h.id, q])
  return (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><TerminalIcon size={18} /></span><div className="pv-names">
        <div className="pv-title">{h.title}</div><div className="pv-sub">{ltr(h.cwd)}</div><div className="pv-sub">{h.script ? 'A conversation that a program ran' : 'A conversation from a terminal'} · {timeAgo(h.mtime)}</div>
      </div></div>
      <div className="pv-body" ref={body} key={`${h.id}\n${q}`}>
        <div className="pv-msg"><div className="pv-who">First prompt</div><div className="user-turn pv-plain">{h.firstPrompt}</div></div>
        {h.lastPrompt && h.lastPrompt !== h.firstPrompt && <div className="pv-msg"><div className="pv-who">Last prompt</div><div className="user-turn pv-plain">{h.lastPrompt}</div></div>}
      </div>
    </div>
  )
}

function FolderPreview({ f }: { f: Folder }) {
  const st = useStore()
  const list = st.sessions.filter((s) => s.kind === 'worker' && s.cwd === f.cwd && machineOf(s.id) === f.machine).sort((a, b) => b.lastActivity - a.lastActivity)
  return (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><FolderIcon size={18} /></span><div className="pv-names">
        <div className="pv-title">{baseName(f.cwd)}</div><div className="pv-sub">{ltr(f.cwd)}</div><div className="pv-sub">Enter starts a new session here.</div>
      </div></div>
      <div className="pv-body">
        {list.map((s) => (
          <div key={s.id} className="pv-session">
            <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={18} child={!!s.parentId} />
            <span className="pv-session-title">{s.title}</span>
            <span className="muted">{s.archived ? 'Archived · ' : ''}{timeAgo(s.lastActivity)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// The end of a task's log: what a progress bar drew last on each line, with no colour codes.
function TaskPreview({ t, q }: { t: Task; q: string }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    setText(null)
    void api<{ text: string }>(`/api/tasks/${t.id}/log`, 'GET').then((r) => {
      // eslint-disable-next-line no-control-regex
      const lines = r.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.split('\r').filter(Boolean).at(-1) ?? '')
      if (!gone) setText(lines.slice(-200).join('\n'))
    }).catch(() => { if (!gone) setText('') })
    return () => { gone = true }
  }, [t.id, t.ended])
  const body = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const m = markHits(el, q)
    if (m) centerIn(el, m)
    else el.scrollTop = el.scrollHeight
  }, [text, q])
  return (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><StateMark t={t} /></span><div className="pv-names">
        <div className="pv-title">{t.title}</div><div className="pv-sub mono">{t.command}</div>
        <div className="pv-sub">{t.ended ? `Ended ${timeAgo(t.ended)}${t.code != null ? ` · exit code ${t.code}` : ''}` : `Running since ${timeAgo(t.started).replace(/ ago$/, '')}`}</div>
      </div></div>
      {text == null ? <div className="pv-body"><div className="pv-none muted">Loading…</div></div>
        : <pre className="pv-body pv-log" ref={body} key={`${text.length}\n${q}`}>{text || 'The log is empty.'}</pre>}
    </div>
  )
}

// The start of a file: text, or an image.
function FilePreview({ sid, path, q }: { sid: string; path: string; q: string }) {
  const url = media(`/api/sessions/${localId(sid)}/file?path=${encodeURIComponent(path)}`, machineOf(sid))
  const [got, setGot] = useState<{ kind: 'text'; text: string; cut: boolean } | { kind: 'image' } | { kind: 'none'; why: string } | null>(null)
  useEffect(() => {
    let gone = false
    setGot(null)
    const MAX = 64 * 1024
    void mfetch(url, { headers: { range: `bytes=0-${MAX - 1}` } }).then(async (r) => {
      if (!r.ok && r.status !== 206) return { kind: 'none' as const, why: r.status === 404 ? 'The file is not there now.' : 'No preview.' }
      const type = r.headers.get('content-type') ?? ''
      if (type.startsWith('image/')) return { kind: 'image' as const }
      if (!type.startsWith('text/') && !/json|javascript|xml/.test(type)) return { kind: 'none' as const, why: 'No preview for this kind of file.' }
      const text = await r.text()
      return { kind: 'text' as const, text, cut: r.status === 206 && text.length >= MAX - 4 }
    }).then((g) => { if (!gone) setGot(g) }).catch(() => { if (!gone) setGot({ kind: 'none', why: 'No preview.' }) })
    return () => { gone = true }
  }, [url])
  const body = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => { const m = body.current && markHits(body.current, q); if (m) centerIn(body.current!, m) }, [got, q])
  return (
    <div className="pv">
      <div className="pv-head"><span className="pal-icon"><FileTypeIcon name={path} /></span><div className="pv-names">
        <div className="pv-title">{baseName(path)}</div><div className="pv-sub">{ltr(dirName(path))}</div>
      </div></div>
      {!got ? <div className="pv-body"><div className="pv-none muted">Loading…</div></div>
        : got.kind === 'image' ? <div className="pv-body pv-image"><img src={url} alt="" /></div>
        : got.kind === 'none' ? <div className="pv-body"><div className="pv-none muted">{got.why}</div></div>
        : <pre className="pv-body pv-log" ref={body} key={`${url}\n${q}`}>{got.text}{got.cut ? '\n…' : ''}</pre>}
    </div>
  )
}
