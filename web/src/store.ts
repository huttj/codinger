// The browser's whole state, in one mutable object with a version counter.
// Components re-render on any change; at this scale that's plenty.

import { useSyncExternalStore } from 'react'
import type { Anchor, ArtifactAnchor, AuthState, Event, ImageRef, Part, RemoteAccess, RemoteStatus, ServerMsg, SessionMeta, Settings, Task, Usage } from '../../shared/types.ts'
import type { RemoteMachine } from '../../shared/remote.ts'
import type { UpdateStatus } from '../../shared/update.ts'
import { itemsOf } from '../../shared/blocks.ts'
import type { E2eNote, E2eState, LinkState } from '../../shared/e2e.ts'
import type { Sock } from '../../shared/tunnel.ts'
import { browserLock, hears, levelSays, mfetch, msocket, mustPair, namesNow, needsWorker, setMustPair, startE2e, workerOn } from './e2e.ts'
import { applyAppearance, holdingAppearance } from './appearance.ts'
import { isReaction } from './emoji.ts'
import type { Artifact, ArtifactTouch, PreviewTarget, ProlificaState } from '../../shared/artifacts.ts'
import { ARTIFACTS_DOOR, type AppStatus } from '../../shared/apps.ts'
import type { LineComment, Verdict } from '../../shared/review.ts'
import type { Board, BoardReplyPart, Tick } from '../../shared/board.ts'
import { DEFAULT_HUB, hubName } from '../../shared/hub.ts'
import { MAIN, changesOf, cleanWorkspaces, latestWs, listOf, mergeWs, sameWs, workspaceIn, type Workspace, type WsState } from '../../shared/workspaces.ts'

// reaction: an emoji alone, shown at the left of its passage, not as a card;
// whole: on a whole paragraph or list item (the reaction button), so not highlighted.
export type NoteDraft = { id: string; kind: 'note'; anchor: Anchor; quote: string; text: string; images: ImageRef[]; createdAt: number; itemKey?: string; reaction?: boolean; whole?: boolean }
// original: for a <draft>, the text as Claude wrote it; approved: it goes back as it is (edits go back anyway).
export type AnswerDraft = { id: string; kind: 'answer'; askKey: string; question: string; choices: string[]; text: string; images: ImageRef[]; createdAt: number; original?: string; approved?: boolean }
// A question or item set aside without a reply ("<msg>:<id>").
export type DismissDraft = { id: string; kind: 'dismiss'; key: string; label: string; createdAt: number }
// An item you did ("<msg>:<id>"); text: a problem you hit doing it. With code (an exit code): a command
// you ran from a <run> block in no item; its key is the block's (Run.card).
export type DoneDraft = { id: string; kind: 'done'; key: string; label: string; text: string; result?: string; code?: number; createdAt: number }
// A command opened in Terminal from a <run> block (by token), and how it ended.
export type Run = { sid: string; card: string; command: string; title?: string; item?: { key: string; label: string }; code?: number; tail?: string; at?: number }
// Your verdict on a file the agent changed in one turn (group), and a comment on lines of a file (shared/review.ts).
// verdict: none on a note on a whole review (path '') before you decide.
export type VerdictDraft = { id: string; kind: 'verdict'; group: string; path: string; rel: string; verdict?: Verdict; text?: string; createdAt: number }
export type LineDraft = { id: string; kind: 'line'; createdAt: number } & LineComment
// A comment on an artifact in the preview pane (ArtifactNotes.tsx); reaction: an emoji alone.
export type ArtDraft = { id: string; kind: 'artifact'; anchor: ArtifactAnchor; quote: string; text: string; images: ImageRef[]; createdAt: number; reaction?: boolean }
// editedAt: your last change to its text (attention data, server/attention.ts).
// A reply on an item of the session's board (Board.tsx); item '' with act 'ask': the user asks for a board.
export type BoardDraft = { id: string; kind: 'board'; item: string; title: string; act: BoardReplyPart['act']; choices: string[]; text: string; images: ImageRef[]; ticks?: Tick[]; createdAt: number }
export type Draft = (NoteDraft | ArtDraft | AnswerDraft | DismissDraft | DoneDraft | VerdictDraft | LineDraft | BoardDraft) & { editedAt?: number }
// startedAt and editedAt: the first and the last keystroke in the text (attention data).
export type Composer = { text: string; images: ImageRef[]; startedAt?: number; editedAt?: number }

// One Codinger server: this page's own (LOCAL), or another machine through
// web.codinger.app (server/remote.ts). On web.codinger.app every machine is remote.
export type Machine = {
  name: string
  connected: boolean
  loaded: boolean          // its hello came
  sessions: SessionMeta[]  // ids made global (globalId)
  settings: Settings
  usage: Usage
  tasks: Task[]            // ids made global too (ownTask)
  artifacts: Artifact[]    // names made global, as session ids are (globalId)
  artifactsPort: number    // where the server that runs its artifacts listens, there
  artifactsDir: string     // the folder of its artifacts, there
  prolifica: ProlificaState
  platform: string
  home: string
  auth: AuthState
  stale: boolean
  staleAt?: number         // the time of its newest code on disk
  update?: UpdateStatus    // its update from origin/main (server/update.ts)
  remote?: RemoteStatus    // its own remote access
  access?: RemoteAccess    // what it shares with this page, when that is not everything (shared/sharing.ts)
  device?: 'laptop' | 'desktop'
  e2e?: E2eState           // its encryption settings, when this page may see them (shared/e2e.ts)
  e2eNote?: E2eNote        // its level, and if this page's connection to it is encrypted
}

// The tabs of the panel beside a session: what its agent showed, its files, its questions and items.
export type PanelTab = 'board' | 'preview' | 'files' | 'items'
// The panel of one session: its tab (null: closed), the tab it opens on again, whether it
// takes the conversation's place too, whether it swapped places with the conversation (swap: the
// panel in the large space, the conversation in the narrow column at the side), whether the panel
// is at the left of the conversation (left; unset: at the left when swapped), and whether Files
// shows its list beside a file (false: hidden).
// (Its width and the list's are in SessionView.tsx and FileBrowser.tsx.)
export type Panel = { tab: PanelTab | null; last?: PanelTab; wide: boolean; swap?: boolean; left?: boolean; list?: boolean }
export const panelLeft = (p: Panel) => p.left ?? !!p.swap

type State = {
  // These belong to a machine: the current one (the selected session's), or for
  // sessions, all of them. Set on the state, they go to that machine.
  connected: boolean
  sessions: SessionMeta[]
  settings: Settings
  usage: Usage
  events: Record<string, Event[]>
  streaming: Record<string, string>
  selected: string
  drafts: Record<string, Draft[]>
  boards: Record<string, Board>   // each session's board, once loaded (loadBoard) or sent
  composer: Record<string, Composer>
  focus: string | null       // a draft id whose textarea should take focus
  showArchived: boolean
  error: string | null
  platform: string
  home: string
  auth: AuthState
  lightbox: { items: { src: string; el?: HTMLImageElement | null }[]; start: number } | null  // images shown full size, from the one at start
  showSteps: boolean          // keep Claude's in-between messages out of the activity rows
  touchPick: boolean          // on a touch screen with the keyboard up, a held finger picks message text (Transcript.tsx)
  money: 'usd' | 'eff' | 'tokens' | 'pct' | 'week'   // how costs show: dollars at API prices, at your effective rate, tokens, or a share of the 5-hour or weekly limit (web/src/cache.ts)
  runs: Record<string, Run>
  tasks: Task[]   // long-running commands agents started (server/tasks.ts), of all the machines
  fileTick: Record<string, number>   // bumped when a tracked file gets a new version
  stale: boolean                     // the server's code on disk is newer than the server
  staleAt?: number
  update?: UpdateStatus              // an update from origin/main that waits, runs or stopped
  restarting: string | null         // the machine that restarts (Restart in the banner), until its hello comes
  loaded: boolean                    // the server's hello came: sessions and settings are real
  page: 'artifacts' | null           // a page in place of the selected session
  artifact: string | null            // the artifact chosen on the Artifacts page; none until you choose one
  artifactV?: number                 // and the version of it on view there (none: the latest)
  settingsPage: string | null        // Settings is open, on this page
  panels: Record<string, Panel>      // by session: the panel beside it (SidePanel.tsx)
  fileOpen: Record<string, { path: string; line?: number; changes?: boolean; group?: string; seq?: number; alone?: boolean; at: number }>   // by session: the file or folder its Files tab shows, the group for review it was opened from, and whether the list hides for it (a document that an agent shows, or a link in the chat)
  boardFiled: Record<string, boolean>   // the sessions whose board shows its filed items (Board.tsx)
  artifacts: Artifact[]              // of all the machines
  preview: Record<string, { target: PreviewTarget; at: number }>   // what each session's preview pane shows
  machines: Record<string, Machine>
  web: boolean                       // this page is web.codinger.app
  email: string | null               // signed in there as
  self: string                       // this machine's name on web.codinger.app, once connected
  remoteShown: boolean  // on a machine's own page: do the sidebar and the search show the other machines' sessions too, in all workspaces (remoteOn)
  sideOpen: boolean                  // on a phone the sidebar covers the page: is it showing
  sideHiddenIn: Record<string, boolean>  // for each workspace, on a wide screen: you hid the sidebar (a click on its splitter, main.tsx; sideHidden)
  collapsed: string[]                // shut panes (pane:<workspace>:<machine>; open:<workspace>:<machine> for an open one that is not connected) and groups (group:<machine>:<id>)
  sideAll: boolean                   // the sidebar shows every session as a row, not only those that need you
  archiveQuery: string               // the archived view shows only the sessions whose folder has this text
  archiveByFolder: boolean           // the archived view puts sessions under their folders, not under your groups
  groupByFolder: boolean             // the active view does the same (the toggle above the sidebar's foot)
  machineOrder: string[]             // the machines' panes in the sidebar, in the order you dragged them to ('': this machine)
  // For each workspace: the order of the machines' panes in the sidebar (if you dragged them there;
  // else machineOrder), and the share of the height of each pane (@local: this machine's), against the others.
  paneOrder: Record<string, string[]>
  paneSizes: Record<string, Record<string, number>>
  workspace: string                  // the workspace the sidebar, the artifacts and the tab show (shared/workspaces.ts)
  // A published transcript, shown read-only (web/src/share.tsx): where its files come from, and
  // whether its tool calls have their input and output or one line each. Null in Codinger itself.
  share: { file(url: string): string; tools: 'line' | 'full' } | null
}

const saved = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? '') ?? d } catch { return d } }
// The commands this tab opened in Terminal, kept over a reload. One that has not ended after 10
// minutes is left out: its window may be closed, and its button must work again.
function savedRuns(): Record<string, Run> {
  try {
    const all = JSON.parse(sessionStorage.getItem('codinger.runs') ?? '{}') as Record<string, Run>
    return Object.fromEntries(Object.entries(all).filter(([, r]) => r.code != null || Date.now() - (r.at ?? 0) < 600_000))
  } catch { return {} }
}
export function keepRuns() {
  try { sessionStorage.setItem('codinger.runs', JSON.stringify(Object.fromEntries(Object.entries(state.runs).slice(-30)))) } catch { /* the storage is full: they stay in memory */ }
}
// How a command ended, as it goes to the agent; and read back from a result that waits to go or
// went (a draft, or a part of a message), for a block in another tab or after a reload.
const runResult = (command: string, code: number, tail?: string) => `$ ${command}\nexit code ${code}${tail ? `\n${tail}` : ''}`
export function savedRun(sid: string, key: string, command: string): { code: number; tail?: string; sent: boolean } | undefined {
  const read = (result: string | undefined, sent: boolean) => {
    const head = `$ ${command}\nexit code `
    if (!result?.startsWith(head)) return undefined
    const m = /^(-?\d+)(?:\n([\s\S]*))?$/.exec(result.slice(head.length))
    return m ? { code: Number(m[1]), ...(m[2] ? { tail: m[2] } : {}), sent } : undefined
  }
  for (const d of draftsOf(sid)) if (d.kind === 'done' && d.key === key) { const r = read(d.result, false); if (r) return r }
  for (const e of sentEventsOf(sid).toReversed()) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'done') for (const i of p.items) if (i.key === key) { const r = read(i.result, true); if (r) return r }
  return undefined
}

// A browser that never chose a session opens the latest one; an empty choice (after a close) stays empty.
const neverSelected = localStorage.getItem('codinger.selected') == null

// On a phone the panel covers the conversation, so they all start closed there.
export const phone = matchMedia('(max-width: 720px)').matches
// The panel of a session you have not changed it in.
const panelNew: Panel = { tab: phone ? null : 'items', wide: false }
let panels: Record<string, Panel> = saved('codinger.panels', {})
if (phone) panels = Object.fromEntries(Object.entries(panels).map(([k, p]) => [k, { ...p, tab: null }]))

export const state = {
  events: {},
  streaming: {},
  selected: saved('codinger.selected', ''),
  // .v2: see sharedKey below; the first load after the change reads the old key.
  drafts: saved('codinger.drafts.v2', null) ?? saved('codinger.drafts', {}),
  composer: saved('codinger.composer.v2', null) ?? saved('codinger.composer', {}),
  boards: {},
  focus: null,
  showArchived: false,
  sideOpen: false,
  error: null,
  lightbox: null,
  showSteps: saved('codinger.showSteps', false),
  touchPick: saved('codinger.touchPick', true),
  // 'both' was a choice until October 2026.
  money: (['usd', 'eff', 'tokens', 'pct', 'week'] as const).find((x) => x === saved('codinger.money', 'pct')) ?? 'pct',
  runs: savedRuns(),
  fileTick: {},
  restarting: null,
  page: null,
  artifact: null,
  settingsPage: null,
  panels,
  fileOpen: {},
  boardFiled: {},
  preview: saved('codinger.preview', {}),
  machines: {},
  web: false,
  email: null,
  self: '',
  remoteShown: saved('codinger.remoteShown', remoteBefore()),
  collapsed: saved('codinger.collapsed', []),
  sideAll: saved('codinger.sideAll', false),
  archiveQuery: '',
  archiveByFolder: saved('codinger.archiveByFolder', false),
  groupByFolder: saved('codinger.groupByFolder', false),
  // Until December 2026 one choice for all workspaces (codinger.sideHidden): it stays with the workspace on view.
  sideHiddenIn: saved<Record<string, boolean>>('codinger.sideHiddenByWorkspace', saved('codinger.sideHidden', false) ? { [saved('codinger.workspace', MAIN)]: true } : {}),
  machineOrder: saved('codinger.machineOrder', []),
  paneOrder: saved('codinger.paneOrder', {}),
  // Until December 2026 one set of sizes for all workspaces (codinger.paneSizes): not kept.
  paneSizes: saved('codinger.paneSizesByWorkspace', {}),
  workspace: saved('codinger.workspace', MAIN),
  share: null,
} as Partial<State> as State

// ---- machines -------------------------------------------------------------------

export const LOCAL = ''
// A remote session's id is "<machine>~<its id there>".
const SEP = '~'
export const machineOf = (id: string) => id.includes(SEP) ? id.slice(0, id.indexOf(SEP)) : LOCAL
export const localId = (id: string) => id.includes(SEP) ? id.slice(id.indexOf(SEP) + 1) : id
export const globalId = (machine: string, id: string) => machine ? `${machine}${SEP}${id}` : id
// A session id that a machine's server or agent wrote, as this page names it: one of that machine's
// own ("abc"), or one on another machine ("laptop~abc", server/remotemail.ts), which may be this page's own.
const selfName = () => state.self || state.machines[LOCAL]?.remote?.name || ''
export function idFrom(machine: string, id: string): string {
  if (!id.includes(SEP)) return globalId(machine, id)
  const m = id.slice(0, id.indexOf(SEP))
  return m === selfName() && !state.web ? localId(id) : id
}
// The other way: a session's id as `machine`'s server and agents name it.
export function idOn(machine: string, id: string): string {
  const m = machineOf(id)
  return m === machine ? localId(id) : m === LOCAL ? `${selfName()}${SEP}${id}` : id
}
// A session id that a server sent (in a message, a task, a tool call): on the current machine.
export const here = (id: string) => idFrom(currentMachine(), id)
// The messages a session wants to send to archived sessions, to sessions in another
// workspace or to sessions with an expired cache: each waits for your yes or no.
export const sendAsksOf = (sessions: SessionMeta[], id: string) =>
  sessions.flatMap((to) => (to.mail ?? []).filter((x) => (x.reopens || x.cross || x.cold) && globalId(machineOf(to.id), x.from) === id).map((mail) => ({ to, mail })))

// Whether the sidebar and the search show a machine's sessions: this page's own always; the
// other machines while you show remote sessions; on the web (no machine of its own) all.
export const hasRemotes = () => !state.web && !!state.machines[LOCAL] && (Object.keys(state.machines).some((n) => n !== LOCAL) || offline().length > 0)
// One choice for all workspaces. With none yet, it is the last workspace's choice from when each had its
// own (codinger.remoteByWorkspace), or the one from before that (codinger.showRemote, codinger.sideTab).
function remoteBefore(): boolean {
  return saved<Record<string, boolean>>('codinger.remoteByWorkspace', {})[saved('codinger.workspace', MAIN)]
    ?? saved('codinger.showRemote', saved<string>('codinger.sideTab', 'local') === 'remote')
}
export const remoteOn = () => state.remoteShown
export function setRemoteOn(on: boolean) { state.remoteShown = on; changed() }
// Each workspace has its own choice to hide the sidebar. Before the page loads, the workspace
// list has only main: the choice is the one of the workspace you chose last.
const wsKey = () => state.loaded ? currentWorkspace().id : state.workspace
export const sideHidden = () => !!state.sideHiddenIn[wsKey()]
export function setSideHidden(on: boolean) { state.sideHiddenIn = { ...state.sideHiddenIn, [wsKey()]: on }; changed() }
export const machineShown = (name: string) => name === LOCAL || state.web || !state.machines[LOCAL] || remoteOn()

const blank = (name: string): Machine => ({ name, connected: false, loaded: false, sessions: [], settings: {}, usage: {}, tasks: [], artifacts: [], artifactsPort: 0, artifactsDir: '', prolifica: null, platform: '', home: '', auth: { state: 'ok' }, stale: false })

// The machines in sidebar order: this page's own first, then the others where you
// dragged them, then any new ones by name.
export function machineList() {
  const rank = (n: string) => n === LOCAL ? -1 : (state.machineOrder.indexOf(n) + 1 || Infinity)
  return Object.values(state.machines).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
}

// What to show when the selected session is gone: the latest active one, anywhere.
// Workers only: a machine that runs an older Codinger can still list its lead agent.
// In the workspace on view, if it has one.
const fallback = () => latestIn(currentWorkspace().id) || (state.sessions.filter((s) => s.kind === 'worker' && !s.archived).sort((a, b) => b.lastActivity - a.lastActivity)[0]?.id ?? '')
// The latest active session in a workspace.
export const latestIn = (ws: string) => state.sessions.filter((s) => s.kind === 'worker' && !s.archived && (ws === ALL || wsOf(s) === ws)).sort((a, b) => b.lastActivity - a.lastActivity)[0]?.id ?? ''

// The machine of the selected session; what Settings and usage show.
export function currentMachine(): string {
  const m = machineOf(state.selected)
  return state.machines[m] ? m : machineList()[0]?.name ?? LOCAL
}
const cur = () => state.machines[currentMachine()] ?? blank(LOCAL)

// Where a machine's server is, from this page.
export const baseOf = (machine: string) => !machine ? '' : state.web ? `/m/${machine}` : `/api/remote/m/${machine}`
// A session's directory, where the files attached in its fields go.
export const cwdOf = (sid: string) => state.sessions.find((x) => x.id === sid)?.cwd
export const urlOf = (path: string, machine = currentMachine()) => baseOf(machine) + path
// An image or file the server keeps (/api/images/…), from the current session's machine.
// A plan with no 5-hour limit: costs show as a share of the weekly limit in place of the 5-hour one
// (web/src/cache.ts). The choice in the browser stays, for a plan that has the limit again.
function noFiveHour() {
  if (state.money === 'pct' && state.usage.noFiveHour) state.money = 'week'
}

export const media = (url: string, machine = currentMachine()) =>
  state.share && /^\/api\/(images|media)\//.test(url) ? state.share.file(url) : url.startsWith('/api/') ? shown(urlOf(url, machine)) : url
// Nothing, while the browser would load a paired machine's file in plain form (e2e.ts, startWorker).
const shown = (url: string) => state.web && needsWorker(url) && !workerOn() ? 'data:,' : url
// The sandbox of a frame that shows an agent's page. A service worker never sees the address of a
// frame with this attribute, so with an encrypted connection the frame has none: the worker then
// puts the same sandbox in the page's headers (sw/main.ts).
export const pageSandbox = (src: string) => state.web && needsWorker(src) ? undefined : 'allow-scripts allow-popups'

// All machines' sessions in one list. Components read it many times in each render (a find for
// each link and each row), and a new list of 500 sessions each time took a large part of a
// render. So the list is kept while each machine has the same list. Do not change it in place.
let allSessions: { from: SessionMeta[][]; list: SessionMeta[] } = { from: [], list: [] }
function sessionsNow() {
  const from = machineList().map((m) => m.sessions)
  if (from.length !== allSessions.from.length || from.some((l, i) => l !== allSessions.from[i])) allSessions = { from, list: from.flat() }
  return allSessions.list
}
let allArtifacts: { from: Artifact[][]; list: Artifact[] } = { from: [], list: [] }
function artifactsNow() {
  const from = machineList().map((m) => m.artifacts)
  // As one machine sends them, the newest change first.
  if (from.length !== allArtifacts.from.length || from.some((l, i) => l !== allArtifacts.from[i])) allArtifacts = { from, list: from.length === 1 ? from[0] : from.flat().sort((a, b) => b.mtime - a.mtime) }
  return allArtifacts.list
}
let allTasks: { from: Task[][]; list: Task[] } = { from: [], list: [] }
function tasksNow() {
  const from = machineList().map((m) => m.tasks)
  if (from.length !== allTasks.from.length || from.some((l, i) => l !== allTasks.from[i])) allTasks = { from, list: from.length === 1 ? from[0] : from.flat() }
  return allTasks.list
}
// A task as its machine sent it, with its id and its session's as this page names them.
const ownTask = (machine: string, t: Task): Task => machine ? { ...t, id: globalId(machine, t.id), sid: idFrom(machine, t.sid) } : t
// An artifact as its machine sent it, with its name and its sessions as this page names them.
function ownArtifact(machine: string, a: Artifact): Artifact {
  const touch = (t: ArtifactTouch) => ({ ...t, sid: idFrom(machine, t.sid) })
  return machine ? { ...a, name: globalId(machine, a.name), edits: a.edits.map(touch), ...(a.created ? { created: touch(a.created) } : {}) } : a
}
// The artifact of that name. On the web, a name with no machine (an address or a choice from before
// December 2026) is one of `machine`'s, else the first that has it.
export function artifactNamed(name: string | null | undefined, machine = ''): Artifact | undefined {
  if (!name) return undefined
  const list = state.artifacts
  return list.find((a) => a.name === name) ?? (state.web && !name.includes(SEP)
    ? list.find((a) => a.name === globalId(machine, name)) ?? list.find((a) => localId(a.name) === name) : undefined)
}
Object.defineProperties(state, {
  artifacts: {
    get: artifactsNow,
    set: (list: Artifact[]) => { for (const m of Object.values(state.machines)) m.artifacts = list.filter((a) => machineOf(a.name) === m.name) },
  },
  sessions: {
    get: sessionsNow,
    set: (list: SessionMeta[]) => { for (const m of Object.values(state.machines)) m.sessions = list.filter((s) => machineOf(s.id) === m.name) },
  },
  connected: { get: () => cur().connected },
  loaded: { get: () => cur().loaded },
  settings: { get: () => cur().settings, set: (v: Settings) => { cur().settings = v } },
  usage: { get: () => cur().usage },
  tasks: { get: tasksNow },
  platform: { get: () => cur().platform },
  home: { get: () => cur().home },
  auth: { get: () => cur().auth },
  stale: { get: () => cur().stale },
  staleAt: { get: () => cur().staleAt },
  update: { get: () => cur().update },
})

// The machine whose appearance this page wears: its own, or on the web the first one.
const looksFrom = () => state.web ? machineList()[0]?.name : LOCAL
// Where a machine's artifacts server is, from this page: on the web, artifacts.codinger.app
// (remote/src/index.ts), or null on the hub's other address, which has none. On a machine's own page,
// another machine's is at a port that this one's server opens for it (doorOf), null until it is open.
export function artifactsBase(machine: string): string | null {
  if (state.web) return machine && location.hostname.startsWith('web.') ? `${location.origin.replace('//web.', '//artifacts.')}/m/${machine}` : null
  if (machine) return doorOf(ARTIFACTS_DOOR, machine)
  const port = state.machines[LOCAL]?.artifactsPort
  return port ? `http://127.0.0.1:${port}` : null
}
// Whether a message came from an artifact's page.
export const fromArtifacts = (origin: string) => state.web
  ? origin === location.origin.replace('//web.', '//artifacts.') && location.hostname.startsWith('web.')
  : origin === artifactsBase(LOCAL) || [...doors].some(([k, d]) => d === origin && k.endsWith(`${SEP}${ARTIFACTS_DOOR}`))
// The address of an artifact's page there. With an encrypted connection the frame first gets a key
// of its own (sw/frame.ts), then goes to that page.
export function artifactSrc(path: string, machine: string): string | null {
  const base = artifactsBase(machine)
  if (!base) return null
  return state.web && needsWorker(`/m/${machine}/`) ? `${base}/_codinger/start#${path}` : base + path
}

// A local app (shared/apps.ts): its session, and where this page shows it. On the hub: at the app's own
// host, by way of the frame's key when the connection is encrypted. On a machine: at a port that its
// server opens for it (server/apps.ts, doorTo).
export const appSession = (id: string) => state.sessions.find((s) => s.apps?.some((a) => a.id === id))
const doors = new Map<string, string | null>()
// The address of that port, for an app or a machine's artifacts; null until the server says it.
function doorOf(id: string, machine: string): string | null {
  const key = `${machine}${SEP}${id}`
  if (!doors.has(key)) { doors.set(key, null); askDoor(key) }
  return doors.get(key) ?? null
}
function askDoor(key: string) {
  const machine = machineOf(key), id = localId(key)
  void api<{ port: number }>(`/api/app-door/${id}${machine ? `?machine=${encodeURIComponent(machine)}` : ''}`, 'GET', undefined, LOCAL)
    .then((r) => { const at = `http://localhost:${r.port}`; if (doors.get(key) !== at) { doors.set(key, at); changed() } }).catch(() => { setTimeout(() => doors.delete(key), 5000) })
}
export function appSrc(id: string): string | null {
  const s = appSession(id)
  if (!s) return null
  const machine = machineOf(s.id)
  if (state.web) {
    if (!location.hostname.startsWith('web.')) return null
    const base = location.origin.replace('//web.', `//app-${id}.`)
    return needsWorker(`/m/${machine}/`) ? `${base}/_codinger/start#/` : `${base}/`
  }
  const door = doorOf(id, machine)
  return door && `${door}/`
}

// If an app runs, with no error on the page: it is asked again and again. Null: the machine does not say.
export async function readApp(sid: string, id: string): Promise<AppStatus | null> {
  try {
    const r = await mfetch(urlOf(`/api/sessions/${localId(sid)}/app/${id}`, machineOf(sid)), { method: 'GET' })
    return r.ok && r.headers.get('content-type')?.includes('json') ? await r.json() : null
  } catch { return null }
}

// The sessions that changed files in an app's folder. None when the machine's Codinger is too old to say.
export async function readAppEditors(sid: string, id: string): Promise<string[]> {
  const machine = machineOf(sid)
  try {
    const r = await mfetch(urlOf(`/api/sessions/${localId(sid)}/app-editors/${id}`, machine), { method: 'GET' })
    return r.ok && r.headers.get('content-type')?.includes('json') ? (await r.json() as string[]).map((x) => globalId(machine, x)) : []
  } catch { return [] }
}

// The open apps whose files a session changed: the ids, by session. Its panel shows them (Artifacts.tsx).
const editedApps = new Map<string, string[]>()
export const editedAppsOf = (sid: string) => editedApps.get(sid) ?? []
export async function loadEditedApps(sid: string) {
  try {
    const r = await mfetch(urlOf(`/api/sessions/${localId(sid)}/edited-apps`, machineOf(sid)), { method: 'GET' })
    if (!r.ok || !r.headers.get('content-type')?.includes('json')) return
    const ids = await r.json() as string[]
    if (ids.join() !== editedAppsOf(sid).join()) { editedApps.set(sid, ids); changed() }
  } catch { /* asked again after the next turn */ }
}

// The hub's name in text ("web.codinger.app"): on the hub, this page's own; on a machine, the hub it
// reaches (shared/hub.ts).
export const hubLabel = () => hubName(state.web ? location.origin : state.machines[LOCAL]?.remote?.hub ?? DEFAULT_HUB)

export const panelOf = (sid: string): Panel => state.panels[sid] ?? panelNew
// Changes a session's panel (then call changed()). A tab it opens on is the one it opens on again.
export function setPanel(sid: string, p: Partial<Panel>) {
  const next = { ...panelOf(sid), ...p }
  if (next.tab) next.last = next.tab
  state.panels = { ...state.panels, [sid]: next }
}
// Opens a tab of the panel in the large space (swapped, SessionView.tsx): for a page or a document
// that an agent shows while you are not in its chat (agentShows). A panel that takes the full width stays so. The narrow column stays on
// its side: the conversation goes where the panel was.
export function setPanelLarge(sid: string, tab: PanelTab) {
  const p = panelOf(sid)
  if (panelFocused(p)) return setPanel(sid, { tab })
  setPanel(sid, { tab, wide: false, swap: true, left: !panelLeft(p) })
}
// The panel is open in the large space (swapped or full width), and the conversation is at the side or hidden.
export const panelFocused = (p: Panel) => !!p.tab && (p.wide || !!p.swap)
// Opens a tab of the panel and keeps the layout: a panel in the large space stays there, and with the
// conversation in the large space the panel opens beside it. A click in the chat uses this. A swapped
// panel that you closed opens beside the conversation, on the side of the narrow column (as toggleSwap).
export function setPanelKeep(sid: string, tab: PanelTab) {
  const p = panelOf(sid)
  if (panelFocused(p)) return setPanel(sid, { tab })
  setPanel(sid, p.swap ? { tab, wide: false, swap: false, left: !panelLeft(p) } : { tab, wide: false })
}
// You are in the chat of this session: the page shows it, and its window has the focus.
const inChat = (sid: string) => document.visibilityState === 'visible' && document.hasFocus() && !state.page && state.selected === sid
// An agent shows a page or a document: it takes the large space only when you are not in its chat.
// When you are, only the tab opens, and the layout stays as you left it.
export function agentShows(sid: string, tab: PanelTab) {
  if (inChat(sid)) setPanelKeep(sid, tab); else setPanelLarge(sid, tab)
}

// Drafts and composers: all of this page's tabs share one copy in localStorage. A tab that wrote its
// whole copy deleted the drafts that the other tabs made since it loaded, and a reload (each restart)
// then read that copy. So each tab keeps, for each session, the JSON it last read or wrote (lastSync),
// and merges three ways with the copy in localStorage: a session that only this tab changed goes in,
// a session that only another tab changed comes in, and a session that both changed merges draft by
// draft (a draft this tab removed, for example a sent one, stays removed).
// The keys end in .v2 because a tab that loaded older code writes its whole copy to the old keys on
// each change of any kind, and this tab then took that stale copy from the storage event and deleted
// the text and the images that you typed in it. Tabs with older code keep the old keys to themselves.
type Shared = 'drafts' | 'composer'
const sharedKey: Record<Shared, string> = { drafts: 'codinger.drafts.v2', composer: 'codinger.composer.v2' }
// An empty list or composer is no entry, so it equals a session with nothing.
const enc = (v: unknown): string | undefined => {
  if (v == null) return undefined
  if (Array.isArray(v)) return v.length ? JSON.stringify(v) : undefined
  const c = v as Composer
  return c.text || c.images?.length ? JSON.stringify(v) : undefined
}
const lastSync: Record<Shared, Record<string, string>> = { drafts: {}, composer: {} }
for (const k of ['drafts', 'composer'] as const) for (const [sid, v] of Object.entries(state[k])) { const s = enc(v); if (s) lastSync[k][sid] = s }
function mergeDrafts(base: string | undefined, mine: string | undefined, theirs: string | undefined): string | undefined {
  const list = (s?: string): Draft[] => s ? JSON.parse(s) : []
  const b = new Map(list(base).map((d) => [d.id, JSON.stringify(d)])), m = list(mine)
  const out = list(theirs).filter((d) => !b.has(d.id) || m.some((x) => x.id === d.id))
  for (const d of m) {
    if (b.get(d.id) === JSON.stringify(d)) continue
    const i = out.findIndex((x) => x.id === d.id)
    if (i >= 0) out[i] = d; else out.push(d)
  }
  return enc(out)
}
// theirs: the copy in localStorage, changed in place. Returns what changed.
function reconcile(k: Shared, theirs: Record<string, unknown>) {
  const mine = state[k] as Record<string, unknown>, base = lastSync[k]
  let mineChanged = false, theirsChanged = false
  const mineSids: string[] = []
  const minePrev = new Map<string, unknown>()   // what this tab had before, for each session it changed
  for (const sid of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)])) {
    const b = base[sid], m = enc(mine[sid]), t = enc(theirs[sid])
    const r = m === b ? t : t === b ? m : k === 'drafts' ? mergeDrafts(b, m, t) : m
    if (r !== m) { mineChanged = true; mineSids.push(sid); minePrev.set(sid, mine[sid]); if (r) mine[sid] = JSON.parse(r); else delete mine[sid] }
    if (r !== t) { theirsChanged = true; if (r) theirs[sid] = JSON.parse(r); else delete theirs[sid] }
    if (r) base[sid] = r; else delete base[sid]
  }
  return { mineChanged, mineSids, minePrev, theirsChanged }
}
// What another tab changed renders again here: a composer renders only itself, as a keystroke
// does (setComposer), so text that you type in one tab does not render all of the other tabs.
// Drafts whose text alone changed render only their fields, as when you type in them here (draftsChanged).
function changedShared(k: Shared, sids: string[], prev: Map<string, unknown>) {
  if (k === 'composer') { for (const sid of sids) changedKey(composerKey(sid)); return }
  const diffs = sids.map((sid) => [sid, textOnly(sid, (prev.get(sid) as Draft[] | undefined) ?? [])] as const)
  if (diffs.some(([, d]) => !d)) return changed()
  for (const [sid, d] of diffs) keyDrafts(sid, d!)
}
function persistShared(k: Shared) {
  const mine = state[k] as Record<string, unknown>
  if (Object.keys(mine).every((sid) => enc(mine[sid]) === lastSync[k][sid]) && Object.keys(lastSync[k]).every((sid) => sid in mine)) return
  const theirs = saved<Record<string, unknown>>(sharedKey[k], {})
  const before = { ...lastSync[k] }
  const r = reconcile(k, theirs)
  // A write that fails (the storage is full) must not count as written: else the next write of
  // another tab, which does not have this change, looks newer and deletes it here.
  if (r.theirsChanged) try { localStorage.setItem(sharedKey[k], JSON.stringify(theirs)) } catch { lastSync[k] = before }
  if (r.mineChanged) queueMicrotask(() => changedShared(k, r.mineSids, r.minePrev))
}
// Another tab wrote: take its changes now, so a draft it sent or a rewind cut does not come back.
addEventListener('storage', (e) => {
  const k = (Object.keys(sharedKey) as Shared[]).find((x) => sharedKey[x] === e.key)
  if (!k) return
  let theirs: Record<string, unknown>
  try { theirs = JSON.parse(e.newValue ?? '{}') ?? {} } catch { return }
  const before = { ...lastSync[k] }
  const r = reconcile(k, theirs)
  if (r.theirsChanged) try { localStorage.setItem(sharedKey[k], JSON.stringify(theirs)) } catch { lastSync[k] = before }
  if (r.mineChanged) changedShared(k, r.mineSids, r.minePrev)
})

let version = 0
const listeners = new Set<() => void>()
let persistTimer = 0
// Changes the server makes (quietly), not you: the address changes in place for them (url.ts).
export let quiet = 0
export function quietly(fn: () => void) { quiet++; try { fn() } finally { quiet-- } }
export const onChanged = (l: () => void) => { listeners.add(l) }
export function changed() {
  version++
  for (const l of listeners) l()
  persistSoon()
}
// A change that only a few components read, for example the text of a message box at each
// keystroke. changed() renders every component that uses useStore again: with a long transcript
// that took about 30 ms for each key. This renders only the components that called useKey(key).
const keyed = new Map<string, { v: number; ls: Set<() => void> }>()
const keyOf = (key: string) => { let k = keyed.get(key); if (!k) keyed.set(key, k = { v: 0, ls: new Set() }); return k }
export function changedKey(key: string) {
  const k = keyOf(key)
  k.v++
  for (const l of k.ls) l()
  persistSoon()
}
export function useKey(key: string) {
  useSyncExternalStore((l) => { const k = keyOf(key); k.ls.add(l); return () => { k.ls.delete(l) } }, () => keyOf(key).v)
}
export const composerKey = (sid: string) => `composer:${sid}`
export const streamKey = (sid: string) => `stream:${sid}`
// One draft (an answer, a comment, a note on Done or on a review): its field renders again when you
// type in it (useKey(draftKey(sid, id))). draftsKey(sid): any draft of the session.
export const draftKey = (sid: string, id: string) => `draft:${sid}:${id}`
export const draftsKey = (sid: string) => `drafts:${sid}`
function persistSoon() {
  clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    persistShared('drafts')
    persistShared('composer')
    localStorage.setItem('codinger.selected', JSON.stringify(state.selected))
    localStorage.setItem('codinger.showSteps', JSON.stringify(state.showSteps))
    localStorage.setItem('codinger.touchPick', JSON.stringify(state.touchPick))
    localStorage.setItem('codinger.preview', JSON.stringify(state.preview))
    localStorage.setItem('codinger.remoteShown', JSON.stringify(state.remoteShown))
    localStorage.setItem('codinger.collapsed', JSON.stringify(state.collapsed))
    localStorage.setItem('codinger.sideAll', JSON.stringify(state.sideAll))
    localStorage.setItem('codinger.archiveByFolder', JSON.stringify(state.archiveByFolder))
    localStorage.setItem('codinger.groupByFolder', JSON.stringify(state.groupByFolder))
    localStorage.setItem('codinger.sideHiddenByWorkspace', JSON.stringify(state.sideHiddenIn))
    localStorage.setItem('codinger.machineOrder', JSON.stringify(state.machineOrder))
    localStorage.setItem('codinger.paneOrder', JSON.stringify(state.paneOrder))
    localStorage.setItem('codinger.paneSizesByWorkspace', JSON.stringify(state.paneSizes))
    localStorage.setItem('codinger.workspace', JSON.stringify(state.workspace))
    localStorage.setItem('codinger.panels', JSON.stringify(state.panels))
  }, 300)
}
export function useStore(): State {
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => version)
  return state
}

// ---- server ---------------------------------------------------------------------

// A call to a Codinger server: a session's own machine for /api/sessions/<id>/…,
// else `machine`, else the current one.
// about: for a read that a click starts, what it loads and what a failure leaves.
export async function api<T = any>(path: string, method = 'POST', body?: unknown, machine?: string, about?: { what: string; then?: string }): Promise<T> {
  // Until /_remote/whoami answers, this page does not know if it is web.codinger.app, where a
  // call to its own server goes to the hub; the panels that load at once ask before that.
  if (whoami) await whoami
  // A call about a session goes to that session's machine, which its id names: the browser keeps a
  // remote session's id as "<machine>~<its id there>", and a bare id is this page's own machine's.
  // It does not go by the session on view: with a remote session open, a call for a local one went
  // to the remote machine, which answered "No session". ("order" is a route, not an id.)
  const sid = /^\/api\/sessions\/([^/?]+)/.exec(path)?.[1]
  if (sid && sid !== 'order') {
    if (sid.includes(SEP)) { machine = machineOf(sid); path = path.replace(sid, localId(sid)) }
    // On the web every session has a machine in its id: a bare one is a slip in the caller, and
    // it goes to the machine on view, as before.
    else if (machine == null && !state.web) machine = LOCAL
    else if (machine == null && import.meta.env.DEV) console.warn(`${method} ${path}: a session id with no machine`)
  }
  // An artifact's name and a task's id say their machine in the same way (ownArtifact, ownTask).
  const art = /^\/api\/(?:artifacts|tasks)\/([^/?]+)/.exec(path)?.[1]
  if (art) {
    if (art.includes(SEP)) { machine = machineOf(art); path = path.replace(art, localId(art)) }
    else if (!state.web) machine = LOCAL
  }
  machine ??= currentMachine()
  // On web.codinger.app every server is a machine's: until the list of machines comes there is
  // none to ask, and the hub would answer with its page.
  if (state.web && !machine) throw new Error(`${method} ${path}: no machine yet`)
  const r = await mfetch(urlOf(path, machine), {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  // A page, not an answer: the request went to a server that does not have this route.
  if (r.ok && r.headers.get('content-type')?.startsWith('text/html')) showError(`${method} ${path}: the server sent a page, not an answer`)
  const j = await r.json().catch(() => ({}))
  if (r.ok) return j
  const msg = j.error ?? `${r.status} ${r.statusText}`
  // A read that a click starts names what did not load, and what that leaves.
  if (about) showError(`${about.what} did not load: ${msg}${about.then ? ` ${about.then}` : ''}`)
  // A machine that does not share something with this one refuses a read (403). The page reads in
  // the background (costs, prices, attention), so that is no news to show: the caller gets the error.
  if (r.status === 403 && (method === 'GET' || method === 'HEAD')) throw new Error(msg)
  if (!about) showError(msg)
  return j
}

// An error shows for a while, then goes (a click closes it sooner).
export function showError(msg: string): never {
  state.error = msg
  setTimeout(() => { if (state.error === msg) { state.error = null; changed() } }, 8000)
  changed()
  throw new Error(msg)
}

// A file you attach to a message goes into dir, the session's directory, under its own
// name (or "name (2)"); returns the name it got.
// It goes in parts, read into memory first: with a File as the body, Safari's service worker can send an
// empty one. progress gets the share that is there, and returns false to stop.
const UPLOAD_PART = 2 * 1024 * 1024
export async function uploadFile(file: File, dir: string, machine?: string, progress?: (share: number) => boolean): Promise<string> {
  const m = machine ?? currentMachine()
  const fail = (why: string): never => showError(`${file.name} did not upload: ${why}`)
  if (!file.size) return fail('the file is empty')
  let id = ''
  for (let at = 0; ;) {
    const part = await file.slice(at, at + UPLOAD_PART).arrayBuffer().catch(() => null)
    if (!part?.byteLength) return fail('the browser could not read it')
    const q = new URLSearchParams({ dir, name: file.name, size: String(file.size), at: String(at), ...(id ? { id } : {}) })
    const r = await mfetch(urlOf(`/api/fs/upload?${q}`, m), { method: 'POST', body: part })
    const j = await r.json().catch(() => ({})) as { error?: string; id?: string; name?: string; got?: number; size?: number }
    if (!r.ok) return fail(j.error ?? `${r.status} ${r.statusText}`)
    at += part.byteLength
    // An older Codinger there takes only the whole file, and says how much came.
    if ((j.got ?? j.size) !== at || (at < file.size && !j.id)) return fail('not all of it arrived. Is Codinger there up to date?')
    if (at >= file.size) return j.name ?? ''
    id = j.id!
    if (progress?.(at / file.size) === false) return ''
  }
}

// The sign-in page on web.codinger.app. On a machine's page (the app on a home screen opens one),
// it comes back to that page.
const signIn = () => location.pathname.startsWith('/m/') ? `/_remote/login?next=${encodeURIComponent(location.pathname + location.search)}` : '/_remote/login'

// Whether this page is web.codinger.app (and who you are there), once start() asks.
let whoami: Promise<{ web?: boolean; email?: string | null }> | null = null

// Start: on web.codinger.app, sign in and find your machines; on a machine, its own server
// (and, once it is connected to web.codinger.app, the other machines).
export async function start() {
  whoami = fetch('/_remote/whoami').then((r) => r.json()).catch(() => ({ web: false }))
    .then((who) => { state.web = !!who.web; return who })
  const who = await whoami
  if (who.web) {
    if (!who.email) { location.href = signIn(); return }
    state.email = who.email
    await startE2e({ machines: () => known, changed, reconnect, appMachine: (id) => { const s = appSession(id); return s && machineOf(s.id) } })
  } else {
    state.machines[LOCAL] = blank(LOCAL)
    void connect(LOCAL)
  }
  void refreshMachines()
  setInterval(() => void refreshMachines(), 30_000)
}

// The lock of a machine: how this page reaches it through the hub. Undefined: nothing to show.
export function lockOf(machine: string): (LinkState & { why?: string }) | undefined {
  return state.web ? browserLock(machine) : machine ? state.machines[LOCAL]?.e2e?.links[machine] : undefined
}
// Close a machine's connection, so that it comes back by the rule that holds now.
function reconnect(machine: string) {
  const ws = sockets.get(machine)
  if (ws) ws.close()
  else if (state.machines[machine]) void connect(machine)
}

const sockets = new Map<string, { close(): void }>()
async function connect(machine: string) {
  if (sockets.has(machine)) return
  const base = baseOf(machine)
  let gone = false
  const slot = { close() { gone = true; if (sockets.get(machine) === slot) again() } }
  // The connection ended, or never came: try again while the machine is in the list.
  const again = () => {
    if (sockets.get(machine) !== slot) return
    sockets.delete(machine)
    const m = state.machines[machine]
    if (m) m.connected = false
    changed()
    if (m) setTimeout(() => { if (state.machines[machine]) void connect(machine) }, gone ? 0 : mustPair(machine) ? 15_000 : machine ? 3000 : 1000)
  }
  sockets.set(machine, slot)
  let ws: Sock
  try { ws = await msocket(base, '/ws') } catch { return again() }
  if (gone) return ws.close()
  slot.close = () => { gone = true; ws.close(); again() }
  ws.onmessage = (m) => quietly(() => onServer(JSON.parse(m.data), machine))
  ws.onopen = () => {
    // Ask for patches of the session list, not the whole list at each change (server/index.ts,
    // broadcastSessions). A server that does not know it sends the whole list.
    ws.send(JSON.stringify({ type: 'patch' }))
    const m = state.machines[machine]
    if (m) m.connected = true
    // Anything that happened while we were away: reload what we had open.
    for (const id of Object.keys(state.events)) if (machineOf(id) === machine) void loadEvents(id, true)
    changed()
  }
  ws.onclose = again
}

// The other machines on web.codinger.app: connect to the new ones, let go of the gone ones.
let known: RemoteMachine[] = []
export async function refreshMachines() {
  if (!state.web && !state.machines[LOCAL]?.remote?.linked) known = []
  else {
    const r = await fetch(state.web ? '/_remote/machines' : '/api/remote/machines').catch(() => null)
    if (r?.status === 401 && state.web) { location.href = signIn(); return }
    if (!r?.ok) return
    known = await r.json()
    if (state.web) namesNow()
  }
  const live = new Set(known.filter((m) => m.connected && m.name !== state.self).map((m) => m.name))
  for (const name of Object.keys(state.machines)) {
    if (name === LOCAL || live.has(name)) continue
    delete state.machines[name]
    sockets.get(name)?.close()
  }
  for (const name of live) { state.machines[name] ??= blank(name); void connect(name) }
  changed()
}
// Machines you connected that are not on line now.
export const offline = () => known.filter((m) => !m.connected && m.name !== state.self).map((m) => m.name)
// Every machine you connected, this one too, with its display name.
export const knownMachines = () => known
// What the sidebar calls a machine: its display name, else its name.
export const labelOf = (name: string) => known.find((m) => m.name === name)?.label ?? name

// After a reload, the list of this machine comes before the lists of the other machines (they
// connect after refreshMachines). The open session of another machine stays selected while its
// list comes; if it has not come in 10 seconds (the machine is off line), the latest session instead.
let waitTimer = 0
function waitForSelected() {
  if (waitTimer) return
  const id = state.selected
  waitTimer = window.setTimeout(() => {
    waitTimer = 0
    if (state.selected !== id || state.sessions.some((s) => s.id === id && s.kind === 'worker')) return
    state.selected = fallback()
    changed()
  }, 10_000)
}

const helloDone: ((machine: string) => void)[] = []
export const onHello = (f: (machine: string) => void) => { helloDone.push(f) }
// A list with a patch (server/index.ts, differ): the items that did not change keep their objects.
function patched<T>(list: T[], p: { changed: T[]; removed: string[]; order?: string[] }, key: (x: T) => string): T[] {
  const by = new Map(list.map((x) => [key(x), x]))
  for (const x of p.changed) by.set(key(x), x)
  for (const k of p.removed) by.delete(k)
  return p.order ? p.order.flatMap((k) => by.get(k) ?? []) : [...by.values()]
}

function onServer(m: ServerMsg, machine: string) {
  const M = state.machines[machine]
  if (!M) return
  const g = (id: string) => globalId(machine, id)
  const own = (list: SessionMeta[]) => machine ? list.map((s) => ({ ...s, id: g(s.id), parentId: s.parentId && g(s.parentId) })) : list
  const looks = looksFrom() === machine
  switch (m.type) {
    case 'hello':
      queueMicrotask(syncWorkspaces)
      Object.assign(M, { sessions: own(m.sessions), settings: m.settings, usage: m.usage, loaded: true, platform: m.platform, home: m.home, auth: m.auth ?? { state: 'ok' }, stale: !!m.stale, staleAt: m.staleAt, update: m.update, remote: m.remote, device: m.device, access: m.access, e2eNote: m.e2e })
      if (state.web) { hears(machine, m.e2e?.level); if (m.e2e) levelSays(machine, m.e2e.level) }
      for (const f of helloDone) f(machine)
      noFiveHour()
      if (looks) applyAppearance(m.settings.appearance)
      if (state.restarting === machine) state.restarting = null
      // A server that started again has other ports.
      if (!machine) for (const key of doors.keys()) askDoor(key)
      if (!machine) onRemote(m.remote)
      // A selected session that is gone, or an old lead: the latest one instead. No session (after a close) stays so.
      // A session of another machine whose list has not come yet stays selected (waitForSelected).
      if (state.selected && machineOf(state.selected) !== machine && !state.machines[machineOf(state.selected)]?.loaded) waitForSelected()
      else if ((state.selected || neverSelected) && !state.sessions.some((s) => s.id === state.selected && s.kind === 'worker')) state.selected = fallback()
      if (!state.selected) state.sideOpen = true  // nothing to show: on a phone, the sessions
      // The archived sessions came without some fields: all of them again for the ones open now.
      for (const id of Object.keys(state.events)) if (machineOf(id) === machine) void fullMeta(id)
      break
    case 'sessions': M.sessions = own(m.sessions); break
    // Only the sessions that changed: the others keep their objects, so what shows them can see
    // that they did not change.
    case 'sessionsPatch': {
      const by = new Map(M.sessions.map((s) => [s.id, s]))
      for (const s of own(m.changed)) by.set(s.id, s)
      for (const id of m.removed) by.delete(g(id))
      M.sessions = m.order ? m.order.flatMap((id) => by.get(g(id)) ?? []) : [...by.values()]
      break
    }
    case 'settings':
      if (looks && holdingAppearance()) { M.settings = { ...m.settings, appearance: M.settings.appearance }; break }
      M.settings = m.settings
      if (looks) applyAppearance(m.settings.appearance)
      queueMicrotask(syncWorkspaces)
      break
    case 'usage': M.usage = m.usage; noFiveHour(); break
    case 'tasks': M.tasks = m.tasks.map((t) => ownTask(machine, t)); break
    case 'tasksPatch': M.tasks = patched(M.tasks, { ...m, changed: m.changed.map((t) => ownTask(machine, t)), removed: m.removed.map(g), ...(m.order ? { order: m.order.map(g) } : {}) }, (t) => t.id); break
    case 'artifacts': Object.assign(M, { artifacts: m.artifacts.map((a) => ownArtifact(machine, a)), artifactsPort: m.port, artifactsDir: m.dir ?? '', prolifica: m.prolifica }); break
    case 'board': state.boards = { ...state.boards, [g(m.sessionId)]: m.board }; break
    case 'artifactsPatch': {
      const p = { ...m, changed: m.changed.map((a) => ownArtifact(machine, a)), removed: m.removed.map(g), ...(m.order ? { order: m.order.map(g) } : {}) }
      Object.assign(M, { artifacts: patched(M.artifacts, p, (a) => a.name), artifactsPort: m.port, artifactsDir: m.dir ?? '', prolifica: m.prolifica })
      break
    }
    // An agent showed a page: it opens in the Preview tab (agentShows: in the large space only when you are not in its chat).
    case 'preview': {
      const sid = g(m.sessionId)
      state.preview = { ...state.preview, [sid]: { target: 'artifact' in m.target ? { ...m.target, artifact: g(m.target.artifact) } : m.target, at: m.at } }
      agentShows(sid, 'preview')
      break
    }
    // An agent showed a markdown file: it opens alone (the list hides) as a document in the Files tab.
    case 'showDoc': {
      const sid = g(m.sessionId)
      agentShows(sid, 'files')
      state.fileOpen = { ...state.fileOpen, [sid]: { path: m.path, changes: false, alone: true, at: m.at } }
      break
    }
    case 'auth': M.auth = m.auth; break
    case 'stale': M.stale = m.stale; M.staleAt = m.staleAt; break
    case 'update': M.update = m.update; break
    case 'device': M.device = m.device; break
    case 'e2e': M.e2e = m.e2e; break
    case 'e2eRequired': if (state.web) setMustPair(machine); break
    case 'remote': M.remote = m.remote; if (!machine) onRemote(m.remote); break
    case 'file': state.fileTick = { ...state.fileTick, [m.path]: (state.fileTick[m.path] ?? 0) + 1 }; break
    case 'run': {
      const run = state.runs[m.token]
      if (!run) break
      Object.assign(run, { code: m.code, tail: m.tail })
      keepRuns()
      // The command ended: how it went waits to go with your next message. The item that asked for
      // it is done; a command in no item goes on its own. A new run replaces the result before it.
      const ref = run.item ?? { key: run.card, label: run.title || run.command.split('\n')[0] }
      if (!draftsOf(run.sid).some((d) => d.kind === 'dismiss' && d.key === ref.key)) {
        markDone(run.sid, ref.key, ref.label)
        const result = runResult(run.command, m.code, m.tail)
        state.drafts[run.sid] = draftsOf(run.sid).map((d) => d.kind === 'done' && d.key === ref.key ? { ...d, result, ...(run.item ? {} : { code: m.code }) } : d)
      }
      break
    }
    case 'event': {
      const sid = g(m.sessionId)
      const list = state.events[sid]
      if (list && (!list.length || list[list.length - 1].seq < m.event.seq)) state.events[sid] = [...list, m.event]
      // Seen only in a window that has the focus: in another tab, app or screen, the turn stays
      // unread, so a push notification comes (server/index.ts, notifyOnChange).
      if (sid === state.selected && document.visibilityState === 'visible' && document.hasFocus() && m.event.t === 'result') void api(`/api/sessions/${sid}/seen`).catch(() => {})
      break
    }
    case 'delta': {
      const sid = g(m.sessionId)
      state.streaming[sid] = m.reset ? '' : (state.streaming[sid] ?? '') + m.text
      // Only the end of that session's transcript shows it (Transcript.tsx, Live).
      changedKey(streamKey(sid))
      return
    }
    case 'truncate': {
      const sid = g(m.sessionId)
      const list = state.events[sid]
      if (list) state.events[sid] = list.filter((e) => e.seq < m.seq)
      state.streaming[sid] = ''
      // Comments and answers on messages that are gone go with them.
      const gone = (msg: string) => Number(msg.split(/[.:]/)[0]) >= m.seq
      // Comments on artifacts stay: they are on no message.
      state.drafts[sid] = draftsOf(sid).filter((d) => d.kind === 'artifact' || d.kind === 'board' || !gone(d.kind === 'note' ? d.anchor.msg : d.kind === 'answer' ? d.askKey : d.kind === 'verdict' || d.kind === 'line' ? d.group ?? '' : d.key))
      break
    }
  }
  serverChanged()
}

// What the servers sent renders once for each frame, not once for each message: a working agent
// sends many messages a second, and each render of a long session took tens of ms. A tab that
// you do not see gets no frames; the timer renders it about once a second (its title and its icon).
let serverPending = false
function serverChanged() {
  if (serverPending) return
  serverPending = true
  const flush = () => { if (!serverPending) return; serverPending = false; cancelAnimationFrame(frame); clearTimeout(timer); quietly(changed) }
  const frame = requestAnimationFrame(flush), timer = setTimeout(flush, 250)
}

// This machine's own remote access changed: who it is there, and whom it can reach.
function onRemote(r: RemoteStatus | undefined) {
  state.self = r?.connected ? r.name : ''
  void refreshMachines()
}

const loading = new Set<string>()
// An archived session came in the hello message without some fields (SessionMeta.slim): all of them.
async function fullMeta(id: string) {
  const M = state.machines[machineOf(id)]
  if (!M?.sessions.some((s) => s.id === id && s.slim)) return
  const full = await api<SessionMeta>(`/api/sessions/${id}`, 'GET').catch(() => null)
  if (!full) return
  // A patch may have brought all of it meanwhile; ids stay as the page has them (globalId).
  M.sessions = M.sessions.map((s) => s.id === id && s.slim ? { ...s, ...full, id: s.id, parentId: s.parentId, slim: undefined } : s)
  changed()
}

// A session opens with its newest events (TAIL), so that it shows at once; the earlier ones follow in
// the background, as the open items, the files and the reviews need all of them.
// early: by session, the first event of the tail, while the earlier events are not here.
const TAIL = 80
const early = new Map<string, Event>()
export const loadingEarlier = (id: string) => early.has(id)

export async function loadEvents(id: string, force = false) {
  void fullMeta(id)
  if ((!force && state.events[id]) || loading.has(id)) return
  loading.add(id)
  try {
    // A reload of an open session gets all of it. A server from before the tail sends the whole list.
    const r = await api<Event[] | { events: Event[]; more: boolean }>(`/api/sessions/${id}/events${state.events[id] ? '' : `?tail=${TAIL}`}`, 'GET', undefined, undefined,
      { what: 'The messages of this session', then: 'It shows none until you open it again.' })
    const ev = Array.isArray(r) ? r : r.events
    // Merge with anything the socket delivered while we were fetching.
    const live = (state.events[id] ?? []).filter((e) => e.seq > (ev.at(-1)?.seq ?? 0))
    state.events[id] = [...ev, ...live]
    early.delete(id)
    if (!Array.isArray(r) && r.more) { early.set(id, ev[0]); void loadEarlier(id, ev[0]) }
    changed()
  } finally { loading.delete(id) }
}

// The events before the tail. first: the tail's first event. A full reload meanwhile makes this moot.
async function loadEarlier(id: string, first: Event) {
  while (early.get(id) === first) {
    const ev = await api<Event[]>(`/api/sessions/${id}/events?before=${first.seq}`, 'GET').catch(() => null)
    if (early.get(id) !== first) return
    // A rewind took the start of the tail away: the whole list again.
    if (state.events[id]?.[0] !== first) return void loadEvents(id, true)
    if (ev) {
      early.delete(id)
      state.events[id] = [...ev, ...state.events[id]]
      return changed()
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
}

// On a phone a transcript renders only its newest messages (Transcript.tsx). Each transcript on the
// page has a function here that renders it from an event on, for what goes to an earlier message.
export const transcripts = new Set<(seq: number) => void>()
export const showFrom = (seq: number) => { if (seq >= 0) for (const f of transcripts) f(seq) }

// hideSide: on a phone, a session you pick covers the sidebar; a close or a fallback leaves it as it is.
export function select(id: string, hideSide = true) {
  state.selected = id
  // A session opens in its own workspace, or in all of them when they are on view.
  const s = state.sessions.find((x) => x.id === id)
  if (s?.kind === 'worker' && state.workspace !== ALL) state.workspace = wsOf(s)
  state.page = null
  if (hideSide) state.sideOpen = false
  changed()
  opened(id)
}
// A session that shows now: its events, and it is seen.
export function opened(id: string) {
  if (!id) return
  void loadEvents(id)
  const s = state.sessions.find((x) => x.id === id)
  if (s?.unread) void api(`/api/sessions/${id}/seen`).catch(() => {})
}
// Back in this window: the session it shows is seen now.
window.addEventListener('focus', () => {
  if (state.sessions.find((x) => x.id === state.selected)?.unread) void api(`/api/sessions/${state.selected}/seen`).catch(() => {})
})

// Open a session at one of its events (a message, or the tool call in an activity row).
export function revealEvent(sid: string, seq: number) {
  select(sid)
  const find = (n: number) => {
    showFrom(seq)
    const el = document.querySelector<HTMLElement>(`[data-sid="${sid}"][data-msg^="${seq}."]`)
      ?? [...document.querySelectorAll<HTMLElement>('.activity[data-seqs]')].find((a) => a.dataset.seqs!.split(',').includes(String(seq)))
    if (!el) { if (n < 30) setTimeout(() => find(n + 1), 150); return }
    if (el.classList.contains('activity') && !el.classList.contains('open')) el.querySelector<HTMLElement>('.activity-line')?.click()
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
  }
  setTimeout(() => find(0), 50)
}

// The Agent call of a background agent (BgTask.id is the agent's id, which its call's result names),
// or undefined when this page has no such call.
export function agentCallOf(sid: string, agent: string): string | undefined {
  const e = (state.events[sid] ?? []).find((x) => x.t === 'tool_result' && x.text.includes(`agentId: ${agent} `))
  return e?.t === 'tool_result' ? e.toolUseId : undefined
}

// Open a tool call in the transcript: its group of tool calls, then the call itself, in view.
export function revealTool(sid: string, tool: string) {
  const e = (state.events[sid] ?? []).find((x) => x.t === 'assistant' && x.blocks.some((b) => b.type === 'tool_use' && b.id === tool))
  if (!e) return
  select(sid)
  const find = (n: number) => {
    showFrom(e.seq)
    const el = document.querySelector<HTMLElement>(`[data-tool="${CSS.escape(tool)}"]`)
    if (!el) {
      const a = [...document.querySelectorAll<HTMLElement>('.activity[data-seqs]')].find((x) => x.dataset.seqs!.split(',').includes(String(e.seq)))
      if (a && !a.classList.contains('open')) a.querySelector<HTMLElement>('.activity-line')?.click()
      if (n < 30) setTimeout(() => find(n + 1), 150)
      return
    }
    if (!el.classList.contains('open')) el.querySelector<HTMLElement>(':scope > .tool-line')?.click()
    el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
  }
  setTimeout(() => find(0), 50)
}

// No session shows: the blank view. On a phone the sessions show in its place.
export function deselect() {
  state.selected = ''
  state.page = null
  state.sideOpen = true
  changed()
}

// The sidebar shows the archived sessions, or the active ones. An open session that is not in
// that list no longer shows: the blank view instead.
export function showArchive(on: boolean) {
  state.showArchived = on
  state.archiveQuery = ''
  const s = state.sessions.find((x) => x.id === state.selected)
  if (s && !!s.archived !== on) state.selected = ''
  changed()
}

// Closing archives the session (its process ends; Reopen brings it back). If it was open, no session shows.
export async function closeSession(id: string) {
  await api(`/api/sessions/${id}`, 'PATCH', { archived: true })
  if (state.selected === id) deselect()
}

// ---- drafts -------------------------------------------------------------------------

export const draftsOf = (sid: string) => state.drafts[sid] ?? []

// Sends whose message the session's events do not have yet. The answer to the POST can come before
// the event (most of all through the hub). In that gap the page knew neither the drafts (deleted)
// nor the message: an answered question or a decided review looked open, and a second press on Go
// went with the next send again. Until the events reach the message (seq, from the server),
// sentEventsOf adds a copy of it to the events that the page reads to know what you sent. An older
// server gives no seq: then the copy goes a minute after the answer; with a seq, after five minutes
// at most (a page with no events of the session).
// The event can also come first (on this machine, often): then the copy goes when the events have a
// message whose parts begin with the sent ones (the server adds waiting mail at the end).
type Sending = { parts: Part[]; sig: string; at: number; seq?: number; done?: number }
const sendingNow: Record<string, Sending[]> = {}
function sendingOf(sid: string): Sending[] {
  const list = sendingNow[sid]
  if (!list?.length) return []
  const ev = state.events[sid] ?? []
  const last = ev.at(-1)?.seq ?? -1
  const arrived = (x: Sending) => ev.slice(-50).some((e) => e.t === 'user' && JSON.stringify(e.parts.slice(0, x.parts.length)) === x.sig)
  const keep = list.filter((x) => !arrived(x) && (!x.done || (x.seq != null && x.seq > last && Date.now() - x.done < 300_000) || (x.seq == null && Date.now() - x.done < 60_000)))
  if (keep.length !== list.length) sendingNow[sid] = keep
  return keep
}
// The session's events, with a copy of each message on its way at the end (seq below 0, so no
// action takes it for a message of the transcript). Only for what you sent: replies, comments,
// verdicts. The transcript does not show the copies. The same list comes back until a change.
const sentCache: Record<string, { ev: Event[] | undefined; list: Sending[]; out: Event[] }> = {}
export function sentEventsOf(sid: string): Event[] {
  const ev = state.events[sid], list = sendingOf(sid)
  if (!list.length) return ev ?? []
  const c = sentCache[sid]
  if (c && c.ev === ev && c.list === list) return c.out
  const out = [...ev ?? [], ...list.map((x, i): Event => ({ t: 'user', seq: -1 - i, ts: x.at, parts: x.parts }))]
  sentCache[sid] = { ev, list, out }
  return out
}

export const composerOf = (sid: string): Composer => state.composer[sid] ?? { text: '', images: [] }

export function addDraft(sid: string, d: Draft) {
  state.drafts[sid] = [...draftsOf(sid), d]
  state.focus = d.id
  changed()
}
// What the rest of the page reads of a draft: all of it but the time of the edit, and of the text
// only whether it counts (hasContent), has text, is an emoji reaction, has letters (an answer to an
// item marked critical, items.ts), and is still the agent's own draft. The emoji of a reaction show
// beside the text, so a reaction keeps its whole text.
function shownOf(d: Draft): string {
  const { editedAt: _, ...rest } = d as Draft & { editedAt?: number }
  const t = 'text' in d && typeof d.text === 'string' ? d.text : null
  if (t == null || ('reaction' in d && d.reaction)) return JSON.stringify(rest)
  return JSON.stringify({ ...rest, text: [hasContent(d), !!t.trim(), isReaction(t), /[\p{L}\p{N}]/u.test(t), d.kind === 'answer' && d.original != null ? t.trim() === d.original.trim() : null] })
}
// The drafts that changed only in what the rest of the page does not read (their text), or null when
// anything else changed: a draft came or went, or it changed in a way that shows elsewhere.
function textOnly(sid: string, before: Draft[]): Draft[] | null {
  const after = draftsOf(sid)
  if (before.length !== after.length) return null
  const out: Draft[] = []
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue
    if (before[i].id !== after[i].id || shownOf(before[i]) !== shownOf(after[i])) return null
    out.push(after[i])
  }
  return out
}
function keyDrafts(sid: string, list: Draft[]) {
  for (const d of list) changedKey(draftKey(sid, d.id))
  changedKey(draftsKey(sid))
}
// After a change of a session's drafts: a keystroke renders only the field of its draft; anything
// more renders the page. Before, each key in an answer or a comment rendered the whole page.
export function draftsChanged(sid: string, before: Draft[]) {
  const d = textOnly(sid, before)
  if (d) keyDrafts(sid, d); else changed()
}

export function updateDraft(sid: string, id: string, patch: Partial<NoteDraft> | Partial<ArtDraft> | Partial<AnswerDraft>) {
  const before = draftsOf(sid)
  const at = 'text' in patch ? { editedAt: Date.now() } : {}
  state.drafts[sid] = draftsOf(sid).map((d) => d.id === id ? { ...d, ...patch, ...at } as Draft : d)
  // A written reply to a set-aside item takes the dismissal back (a reaction does not).
  const d = draftsOf(sid).find((x) => x.id === id)
  if (d?.kind === 'note' && d.itemKey && !d.reaction && hasContent(d)) reviveItem(sid, d.itemKey)
  draftsChanged(sid, before)
}
export function removeDraft(sid: string, id: string) {
  state.drafts[sid] = draftsOf(sid).filter((d) => d.id !== id)
  changed()
}
export function setComposer(sid: string, c: Partial<Composer>) {
  const was = composerOf(sid), next = { ...was, ...c }
  // The first and the last keystroke; an empty composer starts again.
  if (c.text != null && c.text !== was.text) {
    const now = Date.now()
    if (!next.text && !next.images.length) { delete next.startedAt; delete next.editedAt }
    else { next.startedAt = was.text ? was.startedAt ?? now : now; next.editedAt = now }
  }
  state.composer[sid] = next
  // Only the components that read this composer render again (useKey(composerKey(sid))).
  changedKey(composerKey(sid))
}

const order = (msg: string) => msg.split(/[.:]/).map(Number)
const cmp = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0); return 0 }

export function hasContent(d: Draft): boolean {
  if (d.kind === 'dismiss' || d.kind === 'done' || d.kind === 'verdict') return true
  if (d.kind === 'board') return d.act !== 'reply' || !!(d.text.trim() || d.images.length || d.choices.length)   // a tick draft goes when it has no step left (tickStep)
  if (d.kind === 'line') return !!d.text.trim()
  // A draft goes back when edited, or approved as it is.
  if (d.kind === 'answer' && d.original != null) return !!d.text.trim() && (d.text.trim() !== d.original.trim() || !!d.approved)
  return !!(d.text.trim() || d.images.length || (d.kind === 'answer' && d.choices.length))
}

// The questions and items directly inside an item to consider.
function nestedIn(sid: string, key: string): { key: string; label: string }[] {
  const at = key.indexOf(':'), msg = key.slice(0, at), id = key.slice(at + 1)
  const [seq, i] = msg.split('.').map(Number)
  const e = state.events[sid]?.find((x) => x.t === 'assistant' && x.seq === seq)
  const b = e?.t === 'assistant' ? e.blocks[i] : undefined
  return b?.type === 'text' ? itemsOf(b.text).filter((it) => it.parent === id).map((it) => ({ key: `${msg}:${it.id}`, label: it.label })) : []
}

export function dismissItem(sid: string, key: string, label: string) {
  if (draftsOf(sid).some((d) => d.kind === 'dismiss' && d.key === key)) return
  // An untouched reply card for it goes too.
  const keep = draftsOf(sid).filter((d) => !(d.kind === 'note' && d.itemKey === key && !hasContent(d)) && !(d.kind === 'answer' && d.askKey === key && !hasContent(d)))
  state.drafts[sid] = [...keep, { id: uid(), kind: 'dismiss', key, label, createdAt: Date.now() }]
  // So do the questions inside it, which it hides.
  for (const n of nestedIn(sid, key)) dismissItem(sid, n.key, n.label)
  changed()
}
export function undismissItem(sid: string, key: string) {
  const nested = new Set(nestedIn(sid, key).map((n) => n.key))
  state.drafts[sid] = draftsOf(sid).filter((d) => !((d.kind === 'dismiss' || d.kind === 'done') && d.key === key))
  for (const n of nested) undismissItem(sid, n)
  changed()
}

// The item to consider that a question sits directly in, if any.
function parentOf(sid: string, key: string): string | null {
  const at = key.indexOf(':'), msg = key.slice(0, at), id = key.slice(at + 1)
  const [seq, i] = msg.split('.').map(Number)
  const e = state.events[sid]?.find((x) => x.t === 'assistant' && x.seq === seq)
  const b = e?.t === 'assistant' ? e.blocks[i] : undefined
  const up = b?.type === 'text' ? itemsOf(b.text).find((it) => it.id === id)?.parent : undefined
  return up ? `${msg}:${up}` : null
}

// Using a set-aside item takes back its dismissal, and those of the items around it.
export function reviveItem(sid: string, key: string) {
  for (let k: string | null = key; k; k = parentOf(sid, k)) {
    if (draftsOf(sid).some((d) => d.kind === 'dismiss' && d.key === k)) undismissItem(sid, k)
  }
}

export function markDone(sid: string, key: string, label: string) {
  if (draftsOf(sid).some((d) => d.kind === 'done' && d.key === key)) return
  const keep = draftsOf(sid).filter((d) => !(d.kind === 'dismiss' && d.key === key) && !(d.kind === 'note' && d.itemKey === key && !hasContent(d)))
  state.drafts[sid] = [...keep, { id: uid(), kind: 'done', key, label, text: '', createdAt: Date.now() }]
  changed()
}
export function setDoneText(sid: string, key: string, text: string) {
  const before = draftsOf(sid)
  state.drafts[sid] = draftsOf(sid).map((d) => d.kind === 'done' && d.key === key ? { ...d, text, editedAt: Date.now() } : d)
  draftsChanged(sid, before)
}

// Everything queued for a session, in reading order: notes and answers in the
// order their passages appear, then whatever is in the composer.

// leftOpen: the items still open when you send anyway; they go as left open, not dismissed.
export function queuedParts(sid: string, leftOpen: { key: string; label: string }[] = []): Part[] {
  const mine = draftsOf(sid)
  // When you wrote each part (attention data, Settings → Attention data): when its draft began, and your last change.
  const keep = state.machines[machineOf(sid)]?.settings.attention?.parts === true
  const at = (d: { createdAt: number; editedAt?: number }) => keep ? { createdAt: d.createdAt, ...(d.editedAt ? { editedAt: d.editedAt } : {}) } : {}
  const dismissed = mine.flatMap((d) => d.kind === 'dismiss' ? [{ key: d.key, label: d.label, ...at(d) }] : [])
  const pending = leftOpen
  const done = mine.flatMap((d) => d.kind === 'done' ? [{ key: d.key, label: d.label, ...(d.text.trim() ? { text: d.text.trim() } : {}), ...(d.result ? { result: d.result } : {}), ...(d.code != null ? { code: d.code } : {}), ...at(d) }] : [])
  const keyed: { p: Part; k: number[]; t: number }[] = mine.filter((d): d is NoteDraft | AnswerDraft => (d.kind === 'note' || d.kind === 'answer') && hasContent(d)).map((d) => d.kind === 'note'
    ? { p: { kind: 'note', text: d.text, quote: d.quote, anchor: d.anchor, images: d.images, ...(d.itemKey ? { itemKey: d.itemKey } : {}), ...(d.whole ? { whole: true } : {}), ...at(d) }, k: [...order(d.anchor.msg), d.anchor.pieces.at(-1)?.block ?? 0], t: d.createdAt }
    : { p: { kind: 'answer', text: d.text, askKey: d.askKey, question: d.question, choices: d.choices, images: d.images, ...(d.original != null ? { draft: d.text.trim() === d.original.trim() ? 'same' as const : 'edited' as const } : {}), ...at(d) }, k: [...order(d.askKey.split(':')[0]), 9999], t: d.createdAt })
  keyed.sort((a, b) => cmp(a.k, b.k) || a.t - b.t)
  const parts: Part[] = keyed.map((x) => x.p)
  // Comments on artifacts, in the order you wrote them.
  for (const d of mine) if (d.kind === 'artifact' && hasContent(d)) parts.push({ kind: 'artifact', text: d.text, quote: d.quote, anchor: anchorOn(sid, d.anchor), images: d.images, ...at(d) })
  const files = mine.flatMap((d) => d.kind === 'verdict' ? [{ group: d.group, path: d.path, rel: d.rel, verdict: d.verdict, ...(d.text?.trim() ? { text: d.text.trim() } : {}), ...at(d) }] : [])
  const comments = mine.flatMap((d): LineComment[] => {
    if (d.kind !== 'line' || !d.text.trim()) return []
    const { id: _, kind: __, createdAt: ___, editedAt: ____, ...c } = d
    return [{ ...c, ...at(d) }]
  })
  if (files.length || comments.length) parts.push({ kind: 'review', text: '', files, comments })
  // Replies on the board, in the order you wrote them, as one part; their images go with it.
  const board = mine.filter((d): d is BoardDraft => d.kind === 'board' && hasContent(d))
  if (board.length) parts.push({
    kind: 'board', text: '',
    items: board.map((d) => ({ id: d.item, title: d.title, act: d.act, ...(d.choices.length ? { choices: d.choices } : {}), ...(d.text.trim() ? { text: d.text.trim() } : {}), ...(d.images.length ? { images: d.images.length } : {}), ...(d.ticks ? { ticks: d.ticks } : {}) })),
    images: board.flatMap((d) => d.images),
    ...(keep ? { createdAt: Math.min(...board.map((d) => d.createdAt)) } : {}),
  })
  if (done.length) parts.push({ kind: 'done', text: '', items: done })
  if (dismissed.length) parts.push({ kind: 'dismiss', text: '', items: dismissed })
  if (pending.length) parts.push({ kind: 'pending', text: '', items: pending })
  const c = composerOf(sid)
  if (c.text.trim() || c.images.length) parts.push({ kind: 'text', text: c.text, images: c.images, ...(keep && c.startedAt ? { createdAt: c.startedAt, ...(c.editedAt ? { editedAt: c.editedAt } : {}) } : {}) })
  return parts
}

// What the next send takes, for both Send buttons (the chat's and the board's). n: each comment,
// reaction, answer and board reply on its own, and the text in the composer. mail: messages from other
// sessions that wait for the end of the turn; they go in with any send. A slash command goes alone.
export const isCommand = (c: { text: string; images: unknown[] }) => /^\/[\w:.-]+/.test(c.text.trim()) && !c.images.length
export function sendCount(sid: string): { n: number; mail: number; total: number } {
  const c = composerOf(sid)
  if (isCommand(c)) return { n: 1, mail: 0, total: 1 }
  const n = draftsOf(sid).filter(hasContent).length + (c.text.trim() || c.images.length ? 1 : 0)
  const mail = (state.sessions.find((s) => s.id === sid)?.mail ?? []).filter((y) => !y.read && !y.held).length
  return { n, mail, total: n + mail }
}

// mail: messages from other sessions wait to go in; the server adds them, so Send works with no parts.
export async function sendQueued(sid: string, leftOpen: { key: string; label: string }[] = [], mail = false) {
  const parts = queuedParts(sid, leftOpen)
  if (!parts.length && !mail) return
  // The drafts and the text go at once, and the page counts them as sent until the events have
  // the message (sentEventsOf). One you make while the send is out stays for the next send.
  const taken = draftsOf(sid), text = composerOf(sid)
  const sending: Sending = { parts, sig: JSON.stringify(parts), at: Date.now() }
  if (parts.length) sendingNow[sid] = [...sendingNow[sid] ?? [], sending]
  state.drafts[sid] = []
  state.composer[sid] = { text: '', images: [] }
  changed()
  let r: { seq?: number } | undefined
  try { r = await api(`/api/sessions/${sid}/send`, 'POST', { parts }) }
  catch (e) {
    // Nothing went: they come back, with what you wrote meanwhile.
    sendingNow[sid] = (sendingNow[sid] ?? []).filter((x) => x !== sending)
    state.drafts[sid] = [...taken.filter((d) => !draftsOf(sid).some((x) => x.id === d.id)), ...draftsOf(sid)]
    const now = composerOf(sid)
    if (!now.text.trim() && !now.images.length) state.composer[sid] = text
    changed()
    throw e
  }
  sending.seq = typeof r?.seq === 'number' ? r.seq : undefined
  sending.done = Date.now()
  sendingNow[sid] = [...sendingNow[sid] ?? []]
  // For the attention data's own cost (web/src/attention.ts).
  window.dispatchEvent(new CustomEvent('codinger:sent', { detail: { sid, parts } }))
  changed()
}

// Delete one of your messages and everything after it; with parts, send them
// in its place (an edit).
export async function rewind(sid: string, seq: number, parts?: Part[]) {
  await api(`/api/sessions/${sid}/rewind`, 'POST', { seq, ...(parts ? { parts } : {}) })
}

export const uid = () => Math.random().toString(36).slice(2, 10)

// ---- workspaces -------------------------------------------------------------------
// One set of workspaces for all your machines (shared/workspaces.ts): each machine keeps, for each
// workspace, each field with the time of its last change. This page merges the machines' states
// field by field and sends each machine what it does not have, so changes join and never replace
// each other. A machine from before December 2026 has only a list: it counts as changes at the
// time of its list, and it gets the merged list.

// A machine that shares only some workspaces with this page has only those in its list: it neither
// sends changes to this page nor gets them (server/sharing.ts).
const loadedMachines = () => machineList().filter((m) => m.loaded && !m.settings.workspacesPartial)
const stateOf = (m: Machine): WsState => m.settings.wsState ?? changesOf(cleanWorkspaces(m.settings.workspaces ?? []), m.settings.workspacesAt ?? 0)
function mergedWorkspaces(): { state: WsState; list: Workspace[] } {
  const ms = loadedMachines().filter((m) => m.settings.wsState || m.settings.workspaces)
  // Only machines that share some workspaces: the ones they share, joined.
  if (!ms.length) return { state: {}, list: cleanWorkspaces(machineList().filter((m) => m.loaded && m.settings.workspacesPartial).flatMap((m) => m.settings.workspaces ?? [])) }
  const state = ms.map(stateOf).reduce(mergeWs, {})
  return { state, list: listOf(state) }
}
let wsCache: { v: number; list: Workspace[] } | null = null
// Your workspaces, in your order.
export function workspaces(): Workspace[] {
  if (wsCache?.v !== version) wsCache = { v: version, list: mergedWorkspaces().list }
  return wsCache.list
}
// The workspace a session is in.
export const wsOf = (s: Pick<SessionMeta, 'workspace'>) => workspaceIn(s.workspace, workspaces())
// The workspace of a folder on a machine: the one that has most of its active sessions (a tie:
// the one with the latest of them); with none active, the workspace of its latest session. Null:
// no session ran there.
export function folderWorkspace(machine: string, cwd: string): string | null {
  const dir = cwd.trim().replace(/\/+$/, '')
  if (!dir) return null
  const all = state.sessions.filter((s) => s.kind === 'worker' && machineOf(s.id) === machine && s.cwd.replace(/\/+$/, '') === dir)
  const live = all.filter((s) => !s.archived)
  const pool = live.length ? live : all
  const tally = new Map<string, { n: number; at: number }>()
  for (const s of pool) {
    const w = wsOf(s), t = tally.get(w) ?? { n: 0, at: 0 }
    tally.set(w, { n: live.length ? t.n + 1 : 0, at: Math.max(t.at, s.createdAt) })
  }
  return [...tally].sort(([, a], [, b]) => b.n - a.n || b.at - a.at)[0]?.[0] ?? null
}
// The workspace on view: the one you chose, if it is still there.
export const currentWorkspace = (): Workspace => state.workspace === ALL && workspaces().length > 1 ? ALL_WS : workspaces().find((w) => w.id === state.workspace) ?? workspaces()[0]
// Not a workspace that a machine keeps: the choice, in this browser, to see all of them at once.
export const ALL = '*'
export const ALL_WS: Workspace = { id: ALL, name: 'All', icon: 'layout-grid' }
// Whether a workspace is on view.
export const wsShown = (id: string) => { const c = currentWorkspace().id; return c === ALL || c === id }
// The workspace of a group of the sidebar; undefined when it is not there.
export function groupWsOf(machine: string, id: string): string | undefined {
  const g = state.machines[machine]?.settings.groups?.find((x) => x.id === id)
  return g && workspaceIn(g.workspace, workspaces())
}
// Where a new thing goes: the workspace on view; with all of them on view, `near` (the workspace of what it
// comes from), else that of the open session, else main.
export function newThingWs(near?: string): string {
  const c = currentWorkspace().id
  if (c !== ALL) return c
  const sel = state.sessions.find((s) => s.id === state.selected)
  return near ?? (sel ? wsOf(sel) : MAIN)
}
// Whether an artifact shows in a workspace.
export const artifactIn = (a: { workspaces?: string[] }, ws = currentWorkspace().id) =>
  ws === ALL || (a.workspaces?.length ? a.workspaces : [MAIN]).some((w) => workspaceIn(w, workspaces()) === ws)

// The artifacts of the workspace on view, of the machines whose sessions the sidebar shows; and how many
// more there are on the machines that it hides (remoteOn).
export const artifactsShown = () => state.artifacts.filter((a) => artifactIn(a) && machineShown(machineOf(a.name)))
export const artifactsHidden = () => state.artifacts.filter((a) => artifactIn(a) && !a.archived && !machineShown(machineOf(a.name))).length
// The tasks of the workspace on view, of those machines. A task whose session is gone is in main.
export function tasksShown(): Task[] {
  const ws = new Map(state.sessions.map((s) => [s.id, wsOf(s)]))
  return state.tasks.filter((t) => wsShown(ws.get(t.sid) ?? MAIN) && machineShown(machineOf(t.id)))
}
// A comment's place, with the artifact's name as the session that gets it knows it.
export const anchorOn = (sid: string, a: ArtifactAnchor): ArtifactAnchor => ({ ...a, artifact: idOn(machineOf(sid), a.artifact) })

const same = (a: Workspace[] | undefined, b: Workspace[]) => JSON.stringify(a) === JSON.stringify(b)
// Each machine that lacks a change gets it.
function syncWorkspaces() {
  const { state: merged, list } = mergedWorkspaces()
  // A machine whose server is older than workspaces has no list, and would not keep one.
  const ms = loadedMachines().filter((m) => m.connected && (m.settings.wsState || m.settings.workspaces))
  let sent = false
  for (const m of ms) {
    if (m.settings.wsState ? sameWs(m.settings.wsState, merged) : same(m.settings.workspaces, list)) continue
    putWorkspaces(m, merged)
    sent = true
  }
  if (sent) changed()
}
// Changes to one machine: as changes, or as the whole list to a machine from before December 2026.
function putWorkspaces(m: Machine, change: WsState, moveTo?: Record<string, string>) {
  const next = mergeWs(stateOf(m), change), list = listOf(next), at = latestWs(next)
  const old = !m.settings.wsState
  m.settings = { ...m.settings, workspaces: list, workspacesAt: at, ...(old ? {} : { wsState: next }) }
  void api('/api/settings', 'PUT', old ? { workspaces: list, workspacesAt: at, ...(moveTo ? { moveTo } : {}) } : { wsState: change }, m.name).catch(() => {})
}
// Your change to the list goes to every machine. moveTo: for a workspace you removed, where its
// sessions, groups and artifacts go (else main).
export function saveWorkspaces(list: Workspace[], moveTo?: Record<string, string>) {
  const before = mergedWorkspaces().state
  const change = changesOf(cleanWorkspaces(list), Date.now(), before, moveTo)
  for (const m of loadedMachines()) {
    // The browser shows the move at once; the server makes it.
    if (moveTo) m.sessions = m.sessions.map((x) => x.workspace && moveTo[x.workspace] ? { ...x, workspace: moveTo[x.workspace] === MAIN ? undefined : moveTo[x.workspace], group: x.group } : x)
    putWorkspaces(m, change, moveTo)
  }
  if (state.workspace !== ALL && !listOf(mergeWs(before, change)).some((w) => w.id === state.workspace)) state.workspace = MAIN
  changed()
}
// The machines a change to the workspaces reaches from this page, and those it does not reach
// now: not connected, or sharing only some workspaces with this page.
export function workspaceReach(): { reached: Machine[]; missed: string[] } {
  const reached = loadedMachines().filter((m) => m.connected)
  const names = new Set(reached.map((m) => m.name))
  return { reached, missed: [...offline(), ...machineList().filter((m) => !names.has(m.name)).map((m) => m.name)].filter((n, i, a) => a.indexOf(n) === i) }
}
// Send a whole group of a machine to another workspace: it keeps its name and the order of its
// sessions, goes last among the groups there, and its sessions go with it. The server also
// moves the sessions they started (as moveToWorkspace does) and sends the result.
export function groupToWorkspace(machine: string, gid: string, ws: string) {
  const m = state.machines[machine]
  const groups = m?.settings.groups ?? []
  const g = groups.find((x) => x.id === gid)
  const list = workspaces()
  if (!m || !g || workspaceIn(g.workspace, list) === ws) return
  const from = workspaceIn(g.workspace, list)
  const { workspace: _, ...rest } = g
  const others = groups.filter((x) => x.id !== gid)
  others.splice(others.map((x) => workspaceIn(x.workspace, list)).lastIndexOf(ws) + 1, 0, { ...rest, ...(ws !== MAIN ? { workspace: ws } : {}) })
  m.settings = { ...m.settings, groups: others }
  m.sessions = m.sessions.map((x) => x.kind === 'worker' && x.group === gid && wsOf(x) === from ? { ...x, workspace: ws === MAIN ? undefined : ws } : x)
  const sel = state.sessions.find((x) => x.id === state.selected)
  if (sel && !wsShown(wsOf(sel))) state.selected = latestIn(state.workspace)
  changed()
  void api(`/api/groups/${encodeURIComponent(gid)}/workspace`, 'POST', { workspace: ws }, machine)
}
// Send a session (and the sessions it started there) to another workspace, with no group there.
export function moveToWorkspace(s: SessionMeta, ws: string) {
  const m = state.machines[machineOf(s.id)]
  if (!m || wsOf(s) === ws) return
  m.sessions = m.sessions.map((x) => x.id === s.id ? { ...x, workspace: ws === MAIN ? undefined : ws, group: undefined } : x)
  // The open session went away from the workspace on view: the latest one there shows instead.
  if (state.selected === s.id && !wsShown(ws)) state.selected = latestIn(state.workspace)
  changed()
  return api(`/api/sessions/${s.id}`, 'PATCH', { workspace: ws })
}

// ---- boards (Board.tsx, shared/board.ts) ---------------------------------------------

const boardLoads = new Set<string>()
export function loadBoard(sid: string) {
  if (state.boards[sid] || boardLoads.has(sid)) return
  boardLoads.add(sid)
  void api<Board>(`/api/sessions/${sid}/board`, 'GET').then((b) => { if (!state.boards[sid]) { state.boards = { ...state.boards, [sid]: b }; changed() } }).catch(() => {}).finally(() => boardLoads.delete(sid))
}
export const boardDraft = (sid: string, item: string, act?: BoardDraft['act']) => draftsOf(sid).find((d): d is BoardDraft => d.kind === 'board' && d.item === item && (act ? d.act === act : d.act !== 'tick'))
// Ticks on an item's checklist: a draft of their own, beside a reply on the same item. A second click undoes it.
export function tickStep(sid: string, item: string, title: string, t: Tick) {
  const before = draftsOf(sid), was = boardDraft(sid, item, 'tick')
  const old = was?.ticks ?? []
  const ticks = old.some((x) => x.id === t.id) ? old.filter((x) => x.id !== t.id) : [...old, t]
  const d: BoardDraft = { ...(was ?? { id: uid(), kind: 'board', item, title, act: 'tick', choices: [], text: '', images: [], createdAt: Date.now() }), ticks }
  state.drafts[sid] = !ticks.length ? before.filter((x) => x !== was) : was ? before.map((x) => x === was ? d : x) : [...before, d]
  changed()
}
// The one draft of an item: a reply, an acknowledgment or a hide replaces another of the same item.
export function setBoardDraft(sid: string, item: string, title: string, act: BoardDraft['act'], patch: Partial<Pick<BoardDraft, 'choices' | 'text' | 'images'>> = {}) {
  const before = draftsOf(sid)
  const was = boardDraft(sid, item)
  const d: BoardDraft = was && was.act === act ? { ...was, ...patch } : { id: uid(), kind: 'board', item, title, act, choices: [], text: '', images: [], createdAt: Date.now(), ...patch }
  state.drafts[sid] = was ? before.map((x) => x === was ? { ...d, ...('text' in patch ? { editedAt: Date.now() } : {}) } : x) : [...before, d]
  if (was && was.act === act && Object.keys(patch).every((k) => k === 'text')) draftsChanged(sid, before)
  else changed()
}
export function dropBoardDraft(sid: string, item: string) {
  state.drafts[sid] = draftsOf(sid).filter((d) => !(d.kind === 'board' && d.item === item && d.act !== 'tick'))
  changed()
}
// The board's Send button sends through the composer (SessionView.tsx), with its checks.
export const requestSend = (sid: string) => window.dispatchEvent(new CustomEvent('codinger:send', { detail: { sid } }))
