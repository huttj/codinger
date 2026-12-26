// Messages between sessions on two of your machines, through the hub (server/remote.ts).
//
// A session on another machine has the id "<machine>~<its id there>", as the page names it. A
// message to one goes from this server to the hub's /m/<machine>/api/sessions/<id>/inbox, with
// this machine's token. The hub says to the other machine which machine asks, and there it goes in
// as a message from "<this machine>~<the sender's id>", so the receiver can answer.
//
// First the sender asks the receiver's machine, with no text, whether the message may go in
// (GET …/inbox?from=<id>). It may when that machine's sharing settings (server/sharing.ts) let this
// machine write in the receiver's workspace, or when the receiver has a channel to the sender. A
// session gets a channel to each session on another machine that it writes to, so that the other
// one can answer even when this machine shares nothing with that machine.
//
// Else the message waits for your OK in the sender's session (meta.outbox), and nothing of it goes
// to the other machine before that: Allow once, Allow for this session (meta.remoteMailOk), Allow
// for all sessions (settings.remoteMailAll), or Do not send. After a yes it goes at once, marked as
// approved, and the receiver takes it. The page's Remote switch (which sessions the sidebar shows)
// changes none of this.
//
// A message to an archived session always waits for your OK here, as on one machine, also when the other
// machine lets this one write there: a yes takes the session out of the archive there.

import { randomUUID } from 'node:crypto'
import type { OutMail, SessionMeta, StartAsk } from '../shared/types.ts'
import { excerpt } from '../shared/mail.ts'
import { levelIn, seals, type Who } from './sharing.ts'
import { e2eReaches } from './e2e.ts'
import { hubFetch, hubAuth, remoteName } from './remote.ts'
import type { Session } from './session.ts'
import fs from 'node:fs'
import { discard, stage } from './mailfiles.ts'

const SEP = '~'
const MAX_CHANNELS = 50
export const isRemoteId = (id: string) => id.includes(SEP)
export function splitId(id: string): { machine: string; id: string } {
  const i = id.indexOf(SEP)
  return { machine: id.slice(0, i), id: id.slice(i + 1) }
}
// An id an agent wrote for a session on this machine, with this machine's name: the plain id.
export const ownId = (id: string) => id.startsWith(remoteName() + SEP) ? id.slice(remoteName().length + 1) : id

type Ctx = {
  allowAll(): boolean
  setAllowAll(on: boolean): void
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  // Codinger's note to a session (server/mail.ts: a decided message).
  note(s: Session, text: string): void
  workspace(m: SessionMeta): { id: string; name: string }
}
let ctx: Ctx
export const startRemoteMail = (c: Ctx) => { ctx = c }

// A channel from `peer` to the session: it may write here whatever this machine shares.
function openChannel(m: SessionMeta, peer: string) {
  if (m.channels?.includes(peer)) return
  m.channels = [...(m.channels ?? []), peer].slice(-MAX_CHANNELS)
  ctx.changed()
}

// May a message from `from` ("<machine>~<id>") go into the session without the sender's user's OK?
export const mayWrite = (who: Who, m: SessionMeta, from: string) => levelIn(who, m.workspace) === 'write' || !!m.channels?.includes(from)

const allowed = (m: SessionMeta) => !!m.remoteMailOk || ctx.allowAll()
const label = (to: string, title?: string) => { const t = splitId(to); return title ? `"${title}" on ${t.machine}` : `session ${t.id} on ${t.machine}` }

// Nothing of an "encrypted only" session goes to a machine that is not paired (server/e2etool.ts).
async function mayGo(s: Session, machine: string) {
  if (s.meta.encryptedOnly && !await e2eReaches(machine)) throw new Error(`This session is "encrypted only", and ${machine} has no encrypted connection. The user can pair it in Settings → Remote access.`)
}

// What the receiver's machine says before a message: whether it goes in without your OK.
async function check(s: Session, to: string): Promise<{ may: boolean; title?: string; archived?: boolean }> {
  const t = splitId(to)
  const r = await hubFetch(`/m/${t.machine}/api/sessions/${encodeURIComponent(t.id)}/inbox?from=${encodeURIComponent(s.meta.id)}`)
  const j = await r.json().catch(() => ({})) as { may?: boolean; title?: string; archived?: boolean; error?: string }
  if (r.ok && typeof j.may === 'boolean') return { may: j.may, ...(j.title ? { title: j.title } : {}), ...(j.archived ? { archived: true } : {}) }
  // A machine from before this feature has no such route.
  if (r.status === 404 && !j.error?.startsWith('No session')) throw new Error(`${t.machine} does not take messages from other machines (${j.error ?? r.status}). It may run an older Codinger: update it there.`)
  throw new Error(j.error ? `${t.machine}: ${j.error}` : `${t.machine} answered ${r.status}`)
}

// Send a message to a session on another machine, or hold it here for your OK. What the agent
// hears of it, or an error that says why it did not go.
export async function sendRemote(s: Session, to: string, text: string, o: { replyTo?: { id: string; text: string }; files?: { abs: string; name: string; size: number }[] } = {}): Promise<string> {
  const t = splitId(to)
  if (!/^[a-z0-9-]{1,40}$/.test(t.machine) || !/^[\w-]{1,40}$/.test(t.id)) throw new Error(`"${to}" is not a session id. A session on another machine has the id <machine>~<id> (list_sessions with machine).`)
  if (!hubAuth()) throw new Error('This machine is not connected to the Codinger hub, so it cannot reach your other machines. The user can connect it in Settings → Remote access.')
  await mayGo(s, t.machine)
  const c = await check(s, to)
  const out: OutMail = { id: `m${randomUUID().slice(0, 7)}`, ts: Date.now(), to, text, ...(c.title ? { toTitle: c.title } : {}), ...(c.archived ? { reopens: true } : {}), ...(o.replyTo ? { replyTo: o.replyTo } : {}) }
  // A copy of the files waits with the message (server/mailfiles.ts), as you may change yours.
  const files = stage((o.files ?? []).map((f) => ({ name: f.name, src: f.abs })))
  if (files.length) out.files = files
  if (!c.archived && (c.may || allowed(s.meta))) return deliver(s, out, !c.may)
  s.meta.outbox = [...s.meta.outbox ?? [], out]
  ctx.changed()
  void ctx.push({ title: s.meta.title, body: `Asks to write to ${c.archived ? 'archived ' : ''}${label(to, c.title)}: ${excerpt(text, 90)}`, session: s.meta.id })
  if (c.archived) return `Held for the user's OK as \`${out.id}\`: ${label(to, c.title)} is archived. Nothing went to ${t.machine} yet. The user sees your message in your session and says yes or no. Do not send it again, and do not wait for the answer: go on with other work. After a yes, the session leaves the archive and gets it at once; you hear more only if it fails or the user adds a note. After a no, you get a message that says so.`
  return `Held for the user's OK as \`${out.id}\`: ${t.machine} does not let this machine write to ${label(to, c.title)}. Nothing went to ${t.machine} yet. The user sees your message in your session and chooses Allow once, Allow for this session, Allow for all sessions, or Do not send. Do not send it again, and do not wait for the answer: go on with other work. After a yes, it goes at once; you hear more only if it fails or the user adds a note. After a no, you get a message that says so.`
}

// The message, to the other machine. approved: you said yes to it here. A message that goes
// opens a channel back.
async function deliver(s: Session, out: OutMail, approved: boolean): Promise<string> {
  const t = splitId(out.to)
  await mayGo(s, t.machine)
  // Before it goes: the answer may come before this request ends. Closed again if it did not go.
  const fresh = !s.meta.channels?.includes(out.to)
  if (fresh) openChannel(s.meta, out.to)
  try {
    const r = await hubFetch(`/m/${t.machine}/api/sessions/${encodeURIComponent(t.id)}/inbox`, {
      method: 'POST',
      body: {
        from: s.meta.id, title: s.meta.title, text: out.text, ...(out.replyTo ? { replyTo: out.replyTo } : {}), ...(approved ? { approved: true, ...(out.reopens ? { reopen: true } : {}) } : {}),
        ...(out.files?.length ? { files: out.files.map((f) => ({ name: f.name, data: fs.readFileSync(f.path).toString('base64') })) } : {}),
      },
    })
    const j = await r.json().catch(() => ({})) as { text?: string; error?: string }
    if (r.ok && j.text) { discard(out.files); return `On ${t.machine}: ${j.text}` }
    throw new Error(j.error ? `${t.machine}: ${j.error}` : `${t.machine} answered ${r.status}`)
  } catch (e) {
    if (fresh) { s.meta.channels = s.meta.channels?.filter((x) => x !== out.to); ctx.changed() }
    throw e
  }
}

// Your answer to a held message. once, session, all: it goes at once (session and all also let
// the next ones go without asking); no: it does not. The sender hears a no, a failure, or your note.
export async function decideRemote(s: Session, id: string, choice: 'once' | 'session' | 'all' | 'no', note = '') {
  const out = s.meta.outbox?.find((x) => x.id === id)
  if (!out) throw new Error('No such message')
  s.meta.outbox = s.meta.outbox!.filter((x) => x !== out)
  if (choice === 'session') s.meta.remoteMailOk = true
  if (choice === 'all') ctx.setAllowAll(true)
  const to = label(out.to, out.toTitle), words = note.trim()
  let said = '', sent = false
  if (choice === 'no') discard(out.files)
  if (choice === 'no') said = `The user said no to your message \`${id}\` to ${to}: it did not go. Do not send it again unless the user asks.`
  else {
    try {
      const r = await deliver(s, out, true)
      sent = true
      if (words) said = `The user said yes to your message \`${id}\` to ${to}. ${r}`
    } catch (e) {
      said = `The user said yes to your message \`${id}\` to ${to}, but it did not go: ${(e as Error).message}`
    }
  }
  s.meta.sendAnswers = Object.fromEntries(Object.entries({ ...s.meta.sendAnswers, [id]: sent }).slice(-50))
  ctx.changed()
  if (said && !s.meta.archived) ctx.note(s, words ? `${said}\n\nThe user's note: ${words}` : said)
}

// ---- a new session on another machine (start_session with machine) --------------------

// A JSON answer from another machine, or an error that names it.
async function ask<T>(machine: string, path: string, body?: unknown): Promise<T> {
  const r = await hubFetch(`/m/${machine}${path}`, body === undefined ? {} : { method: 'POST', body })
  const j = await r.json().catch(() => null) as T & { error?: string } | null
  if (!r.ok || !j) throw new Error(`${machine}: ${j?.error ?? `answered ${r.status}`}`)
  return j
}

// Before the request waits for your OK: the machine answers, the directory is there, and so is
// the agent CLI. Returns the directory's full path there.
export async function checkStart(machine: string, cwd: string, provider: string): Promise<string> {
  if (!/^[a-z0-9-]{1,40}$/.test(machine)) throw new Error(`"${machine}" is not a machine name. list_sessions with no filter names the other machines.`)
  if (!hubAuth()) throw new Error('This machine is not connected to the Codinger hub, so it cannot reach your other machines. The user can connect it in Settings → Remote access.')
  if (!cwd) throw new Error(`Give cwd: a directory on ${machine}. list_sessions with machine shows the directories of the sessions there.`)
  const at = await ask<{ path: string; kind: string }>(machine, `/api/fs/stat?path=${encodeURIComponent(cwd)}`)
  if (at.kind !== 'dir') throw new Error(`Not a directory on ${machine}: ${at.path}`)
  if (provider !== 'claude') {
    const p = (await ask<{ id: string; installed: boolean; runs?: boolean }[]>(machine, '/api/providers')).find((x) => x.id === provider)
    if (!p?.installed || !p.runs) throw new Error(`${machine} cannot run sessions on ${provider}`)
  }
  return at.path
}

// Start it there, then send the prompt as a message from s. That machine's sharing settings must
// let this one write in the workspace. problem: the session is there, but the prompt did not go.
export async function startThere(s: Session, a: StartAsk & { machine: string }, o: { permissionMode: string; flags?: string[] }): Promise<{ id: string; title: string; problem?: string }> {
  const m = await ask<SessionMeta>(a.machine, '/api/sessions', {
    cwd: a.cwd, title: a.title, provider: a.provider, model: a.model ?? null, effort: a.effort ?? null, ...o, parentId: null, workspace: s.meta.workspace ?? null,
  })
  const id = `${a.machine}${SEP}${m.id}`
  try {
    await deliver(s, { id: `m${randomUUID().slice(0, 7)}`, ts: Date.now(), to: id, toTitle: m.title, text: a.prompt }, true)
    return { id, title: m.title }
  } catch (e) { return { id, title: m.title, problem: (e as Error).message } }
}

// ---- the other machines' sessions, for list_sessions ----------------------------------

// The other machines that are on line, from the hub; kept for a minute.
let machines: { at: number; names: string[] } = { at: 0, names: [] }
export async function otherMachines(): Promise<string[]> {
  if (!hubAuth()) return []
  if (Date.now() - machines.at < 60_000) return machines.names
  try {
    const r = await hubFetch('/_remote/machines')
    const list = r.ok ? await r.json() as { name: string; connected: boolean }[] : []
    machines = { at: Date.now(), names: list.filter((m) => m.connected && m.name !== remoteName()).map((m) => m.name) }
  } catch { machines = { at: Date.now(), names: [] } }
  return machines.names
}

// messages: 'yes' when a message goes in at once; 'asks' when it waits for the user's OK in the
// sender's session first; 'closed' when the receiver's inbox is closed.
export type RemoteListed = { id: string; title: string; cwd: string; status: string; workspace: string; messages: 'yes' | 'asks' | 'closed' }

// The sessions of another machine that this machine may see there.
export async function remoteSessions(machine: string): Promise<RemoteListed[]> {
  const r = await hubFetch(`/m/${machine}/api/inbox`)
  const j = await r.json().catch(() => null) as RemoteListed[] | { error?: string } | null
  if (!r.ok || !Array.isArray(j)) throw new Error(`${machine}: ${(j && !Array.isArray(j) && j.error) || `answered ${r.status}`}${r.status === 404 ? ' (it may run an older Codinger)' : ''}`)
  return j.map((x) => ({ ...x, id: `${machine}${SEP}${x.id}` }))
}

// The last turns of a session on another machine, as text (read_session). That machine lets this
// one read a session only in a workspace it shares with this machine (server/sharing.ts checkApi).
export async function readRemote(to: string, turns: number, maxChars: number): Promise<string> {
  const t = splitId(to)
  if (!/^[a-z0-9-]{1,40}$/.test(t.machine) || !/^[\w-]{1,40}$/.test(t.id)) throw new Error(`"${to}" is not a session id. A session on another machine has the id <machine>~<id> (list_sessions with machine).`)
  if (!hubAuth()) throw new Error('This machine is not connected to the Codinger hub, so it cannot reach your other machines. The user can connect it in Settings → Remote access.')
  const r = await hubFetch(`/m/${t.machine}/api/sessions/${encodeURIComponent(t.id)}/digest?turns=${turns}&max=${maxChars}`)
  const j = await r.json().catch(() => ({})) as { title?: string; text?: string; error?: string }
  if (r.ok && typeof j.text === 'string') return `"${j.title ?? t.id}" on ${t.machine}:\n${j.text || '(no turns yet)'}`
  if (r.status === 404 && !j.error?.startsWith('No session')) throw new Error(`${t.machine} cannot send transcripts to other machines (${j.error ?? r.status}). It may run an older Codinger: update it there.`)
  if (r.status === 404) throw new Error(`${t.machine} has no session ${t.id} that it shares with this machine. Call list_sessions with machine.`)
  throw new Error(j.error ? `${t.machine}: ${j.error}` : `${t.machine} answered ${r.status}`)
}

// This machine's sessions, for a caller (GET /api/inbox): the ones in the workspaces it sees,
// not archived.
export function inboxList(who: Who, metas: SessionMeta[]): RemoteListed[] {
  const caller = who.remote ? who.via + SEP : null
  return metas.filter((m) => m.kind === 'worker' && !m.archived).flatMap((m) => {
    const l = levelIn(who, m.workspace)
    if (!l) return []
    const f = m.mailFilter
    const open = !f || f.mode === 'any' || (f.mode === 'only' && !!caller && !!f.ids?.some((x) => x.startsWith(caller)))
    const ch = !!caller && !!m.channels?.some((x) => x.startsWith(caller))
    return [{ id: m.id, title: m.title, cwd: seals(who, m.id) ? '' : m.cwd, status: m.status, workspace: ctx.workspace(m).name, messages: !open ? 'closed' : l === 'write' || ch ? 'yes' : 'asks' }]
  })
}
