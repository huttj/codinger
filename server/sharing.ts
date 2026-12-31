// What a caller through web.codinger.app can see and do on this machine (shared/sharing.ts).
//
// Every request and WebSocket that comes through the hub has x-codinger-remote, and the caller in
// x-codinger-from (server/remote.ts sets both; a caller cannot). A request from this machine's own
// page has neither, and nothing here limits it.
//
// The checks allow what they name, and refuse the rest: a route that is new and not named here
// is open to a caller with "everything" only.

import type http from 'node:http'
import { accessFor, callerKey, type Access, type Level } from '../shared/sharing.ts'
import type { RemoteAccess, ServerMsg, SessionMeta, Settings, Task } from '../shared/types.ts'
import type { Artifact } from '../shared/artifacts.ts'
import { MAIN, workspaceIn, type Workspace } from '../shared/workspaces.ts'
import { callerOf, remoteName, remoteStatus, sharing, TUNNEL_HEADER } from './remote.ts'
import { hubName } from '../shared/hub.ts'

// name: for messages that say what it may not do; via: for the transcript, under each message it sends.
// machine: one of your machines (not a browser), as the hub says.
export type Who = { remote: false } | { remote: true; access: Access | null; name: string; via: string; machine: boolean; encrypted: boolean }
type Some = Extract<Access, { all: false }>

export class Denied extends Error { status = 403 }

export function whoIs(headers: http.IncomingHttpHeaders): Who {
  if (!headers['x-codinger-remote']) return { remote: false }
  const caller = callerOf(headers)
  // A hub from before December 2026 does not say who asks: only "everything, with everyone" lets it in.
  const access = accessFor(sharing(), caller ? callerKey(caller) : null)
  const hub = hubName(remoteStatus().hub)
  const name = !caller ? `a caller that the hub does not name (update ${hub})` : caller.kind === 'web' ? `browsers at ${hub}` : caller.name
  return { remote: true, access, name, via: caller?.kind === 'machine' ? caller.name : hub, machine: caller?.kind === 'machine', encrypted: !!headers[TUNNEL_HEADER] }
}

// What the page of a caller hears of its access, in its hello. Nothing for "everything".
export function accessNote(who: Who): RemoteAccess | undefined {
  if (!who.remote || who.access?.all) return undefined
  return who.access ? { level: 'some', manage: who.access.manage } : { level: 'none', manage: false }
}

// Where to look things up; server/index.ts gives them.
type Deps = {
  session(id: string): SessionMeta | undefined
  workspaces(): Workspace[]
  tasks(): Task[]
  sessions(): SessionMeta[]
  sealed(artifact: string): boolean
}
let deps: Deps
export const sharingDeps = (d: Deps) => { deps = d }

// ---- encrypted only (server/e2etool.ts) ------------------------------------------------
//
// A caller whose connection is not encrypted end to end gets the name of such a session or artifact,
// and nothing of it, whatever this machine shares with it.

const plain = (who: Who) => who.remote && !who.encrypted
export const seals = (who: Who, sid: string) => plain(who) && !!deps.session(sid)?.encryptedOnly
// A broadcast to this caller must be looked at.
export const mustSeal = (who: Who) => plain(who) && deps.sessions().some((m) => m.encryptedOnly)
const lockedMeta = (m: SessionMeta): SessionMeta => ({
  id: m.id, kind: m.kind, title: m.title, cwd: '', parentId: m.parentId, model: null, permissionMode: m.permissionMode, claudeSessionId: '', started: m.started,
  createdAt: m.createdAt, lastActivity: m.lastActivity, status: m.status, running: m.running, unread: m.unread, compacting: false, lastText: '', error: null, context: { used: 0, window: m.context.window },
  pendingAsks: 0, archived: m.archived, order: m.order, workspace: m.workspace, group: m.group, look: m.look, starred: m.starred, encryptedOnly: true, locked: true, readOnly: true,
})
const lockMetas = (list: SessionMeta[]) => list.map((m) => m.encryptedOnly ? lockedMeta(m) : m)
const lockArtifact = (a: Artifact): Artifact => a.encryptedOnly ? { name: a.name, title: a.title, mtime: 0, edits: [], workspaces: a.workspaces, archived: a.archived, encryptedOnly: true, locked: true } : a
function seal(who: Who, m: ServerMsg): ServerMsg | null {
  if (!plain(who)) return m
  switch (m.type) {
    case 'hello': case 'sessions': return { ...m, sessions: lockMetas(m.sessions) }
    case 'sessionsPatch': return { ...m, changed: lockMetas(m.changed) }
    case 'tasks': return { ...m, tasks: m.tasks.filter((t) => !seals(who, t.sid)) }
    case 'artifacts': return { ...m, artifacts: m.artifacts.map(lockArtifact) }
    // Such a caller gets the whole list (server/index.ts, broadcastPatch).
    case 'tasksPatch': case 'artifactsPatch': return null
    case 'event': case 'delta': case 'truncate': case 'run': case 'preview': case 'board': case 'showDoc': return seals(who, m.sessionId) ? null : m
    default: return m
  }
}
const needsLock = (what: string) => new Denied(`This ${what} is "encrypted only". Pair this browser or machine with ${remoteName()} in Settings → Remote access.`)

const wsOf = (m: SessionMeta) => workspaceIn(m.workspace, deps.workspaces())
const anyWrite = (a: Some) => Object.values(a.ws).includes('write')
// A caller's level in a workspace; null: it does not see it.
export function levelIn(who: Who, ws: string | null | undefined): Level | null {
  if (!who.remote || who.access?.all) return 'write'
  return who.access?.ws[workspaceIn(ws, deps.workspaces())] ?? null
}
// A caller's level in a session: the level of the session's workspace.
function sessionLevel(a: Some, id: string): Level | null {
  const m = deps.session(id)
  return m && m.kind === 'worker' ? a.ws[wsOf(m)] ?? null : null
}

const denied = (who: Extract<Who, { remote: true }>, what: string) =>
  new Denied(`${remoteName()} does not let ${who.name} ${what}. Change this in Settings → Remote access on ${remoteName()}.`)

// Reads of the whole machine that a caller who can run things here anyway may make.
const WRITER_READS = new Set(['usage', 'meter', 'costs', 'estimates', 'history', 'recent-dirs', 'context', 'agents-md', 'mcp'])

// An API request (/api/<a>/<id>/<b>…). Throws Denied, or a 404 for a session the caller does not see.
export function checkApi(who: Who, method: string, [a, id, b]: string[], notFound: (what: string) => Error) {
  if (!who.remote) return
  if (plain(who)) {
    if (a === 'sessions' && id && seals(who, id)) throw needsLock('session')
    if (a === 'tasks' && id && seals(who, deps.tasks().find((x) => x.id === id)?.sid ?? '')) throw needsLock('session')
    // The log of an app that is "encrypted only" can show the app's data.
    const t = a === 'tasks' && id ? deps.tasks().find((x) => x.id === id) : undefined
    if (t?.app && deps.session(t.sid)?.apps?.find((x) => x.id === t.app)?.encryptedOnly) throw needsLock('app')
    if (a === 'artifacts' && id && deps.sealed(id)) throw needsLock('artifact')
  }
  // The usage ledger goes to each of your machines whatever this machine shares, so that the cost
  // totals are the same everywhere. The route leaves out the titles of sessions the caller does not see.
  if (who.machine && a === 'usage' && id === 'ledger' && method === 'GET') return
  // A message from a session on another machine, and the question before it: the route decides,
  // by what this machine shares, the session's channels, and your OK on the sender's machine
  // (server/remotemail.ts).
  if (who.machine && a === 'sessions' && id && b === 'inbox' && (method === 'POST' || method === 'GET')) return
  const acc = who.access
  if (!acc) throw denied(who, 'see or use anything here')
  if (acc.all) return
  const read = method === 'GET' || method === 'HEAD'
  // Content-addressed images and media, and the model list: nothing that names a workspace.
  if (read && (a === 'models' || a === 'providers' || a === 'agent-logos' || a === 'images' || a === 'media')) return
  if (a === 'remote' && read && !id) return
  if (a === 'app') return // the route decides, by the app's session
  if (a === 'inbox' && read && !id) return // only the sessions of its workspaces: in the route (server/remotemail.ts)
  if (a === 'sessions') {
    if (!id && method === 'POST') { if (anyWrite(acc)) return; throw denied(who, 'start sessions') } // the workspace: in the route
    if (id === 'order' && method === 'PUT' && anyWrite(acc)) return                                   // only its sessions: in the route
    if (id === 'order') { if (acc.manage) return; throw denied(who, 'change the order of the sidebar') }
    const l = id ? sessionLevel(acc, id) : null
    if (!l) throw notFound(`No session ${id}`)
    if (read || l === 'write') return
    throw denied(who, 'change this session (it can only read it)')
  }
  if (a === 'tasks') {
    if (!id && read) return // only its sessions' tasks: in the route
    const t = deps.tasks().find((x) => x.id === id)
    const l = t ? sessionLevel(acc, t.sid) : null
    if (!l) throw notFound(`No task ${id}`)
    if (read || l === 'write') return
    throw denied(who, 'stop or remove this task')
  }
  if (a === 'artifacts' && !id && read) return // only its workspaces' artifacts: in the route
  if (a === 'images' && method === 'POST' && anyWrite(acc)) return
  if (anyWrite(acc)) {
    if (read && WRITER_READS.has(a)) return
    if (a === 'fs' && ['dirs', 'search', 'stat', 'exists', 'upload', 'reveal', 'pick'].includes(id)) return
    if (a === 'mcp' && method === 'POST' && !id) return // look for servers in a folder
    if (a === 'history' && b === 'resume' && acc.ws[MAIN] === 'write') return // it comes back in main
  }
  // Managing the machine: settings, restart, update, AGENTS.md, MCP servers, tracked files, artifacts.
  // Never the end of a command run in a Terminal window here (runs): that comes from this machine.
  if (acc.manage && a !== 'runs') return
  throw denied(who, read ? 'see this' : 'do this')
}

// A WebSocket message, as a caller with some access gets it; null: it gets none.
export function filterMsg(who: Who, msg: ServerMsg): ServerMsg | null {
  const m = seal(who, msg)
  if (!m) return null
  if (!who.remote || who.access?.all) return m
  const acc = who.access
  if (!acc) return m.type === 'hello' ? { ...m, sessions: [], settings: filterSettings(null, m.settings), access: accessNote(who) } : null
  const sees = (sid: string) => !!sessionLevel(acc, sid)
  switch (m.type) {
    case 'hello': return { ...m, sessions: filterMetas(acc, m.sessions), settings: filterSettings(acc, m.settings), access: accessNote(who) }
    case 'sessions': return { ...m, sessions: filterMetas(acc, m.sessions) }
    case 'settings': return { ...m, settings: filterSettings(acc, m.settings) }
    case 'tasks': return { ...m, tasks: m.tasks.filter((t) => sees(t.sid)) }
    case 'artifacts': return { ...m, artifacts: filterArtifacts(acc, m.artifacts) }
    // Their keys name what it may not see: such a caller gets the whole list, filtered (server/index.ts, broadcastPatch).
    case 'tasksPatch': case 'artifactsPatch': return null
    case 'event': case 'delta': case 'truncate': case 'run': case 'preview': case 'board': return sees(m.sessionId) ? m : null
    case 'file': return acc.manage ? m : null
    default: return m
  }
}

export const filterTasks = (who: Who, all: Task[], tasks = all.filter((t) => !seals(who, t.sid))) => !who.remote || who.access?.all ? tasks : who.access ? tasks.filter((t) => sessionLevel(who.access as Some, t.sid)) : []
export const artifactsFor = (who: Who, list: Artifact[]) => !who.remote ? list : filterArtifacts(who.access, plain(who) ? list.map(lockArtifact) : list)
export function filterArtifacts(acc: Access | null, list: Artifact[]): Artifact[] {
  if (acc?.all) return list
  return acc ? list.filter((x) => (x.workspaces?.length ? x.workspaces : [MAIN]).some((w) => acc.ws[workspaceIn(w, deps.workspaces())])) : []
}
// A read-only session says so, so the page can keep its box for messages shut.
const filterMetas = (acc: Some, list: SessionMeta[]) => list.flatMap((m) => {
  const l = m.kind === 'worker' ? acc.ws[wsOf(m)] : undefined
  return !l ? [] : l === 'read' ? [{ ...m, readOnly: true }] : [m]
})
// Only the workspaces it sees, and a list that the page must not take to other machines.
function filterSettings(acc: Some | null, s: Settings): Settings {
  const sees = (w: string | undefined) => !!acc?.ws[workspaceIn(w, deps.workspaces())]
  const { workspacesAt: _, wsState: _s, trackedFiles, ...rest } = s
  return {
    ...rest,
    workspaces: (s.workspaces ?? []).filter((w) => sees(w.id)),
    groups: (s.groups ?? []).filter((g) => sees(g.workspace)),
    workspacesPartial: true,
    ...(acc?.manage && trackedFiles ? { trackedFiles } : {}),
  }
}

// An artifact page through artifacts.codinger.app: only from a workspace the caller sees.
export function artifactAllowed(headers: http.IncomingHttpHeaders, workspaces: string[] | undefined, sealed = false): boolean {
  const who = whoIs(headers)
  if (sealed && plain(who)) return false
  if (!who.remote || who.access?.all) return true
  return filterArtifacts(who.access, [{ workspaces } as Artifact]).length > 0
}
