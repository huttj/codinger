// Sessions that work together: a worker can start child sessions, see the other sessions,
// and send them messages. A message goes in at once, or when the receiver's turn ends.
// A parent and its children may always write to each other; other sessions too, unless the
// receiver narrowed its inbox with set_inbox. A parent can archive its children. A message to an archived session waits for your yes or no:
// a yes takes the session out of the archive, so a parent can reuse a child that has the context. So does a message to
// a session with an expired prompt cache and a context past the size in Settings: it writes that context to the cache again.
// A child's parent hears when the child goes idle after work the parent sent it; to a parent with such a cache, that note waits too. A child's message to its parent waits for the child's next tool call: if
// its turn ends first, the parent gets one message that says so, and no separate idle note. Past MAX_RUN messages in a row from one sender, with no word from you in
// either session, a message waits for your OK. A message to a session in another workspace
// waits for your yes or no, as one to an archived session does, except between a parent and its children.
// A session can also start a session that is not its child (start_session): it waits for your
// Start or Do not start, unless the agent says you told it to start it.
// A parent can send a message into the turn of its child or grandchild (interrupt): Claude Code
// reads it with its next tool result, as your own message during a turn, and loses no work. Any
// sender can list, change and take back its messages that wait (edit_queue), and hears once
// when one has waited WAIT_NOTE (unless it sent it with wait_note false).

import { dropAsks } from './apps.ts'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Mail, Part, PermissionMode, SessionMeta, StartAsk } from '../shared/types.ts'
import { MAX_RUN, excerpt } from '../shared/mail.ts'
import { cacheLeft, knownTtl } from '../shared/cache.ts'
import type { Session } from './session.ts'
import type { Tool } from './mcp.ts'
import { knownProviders } from './providers.ts'
import { PROVIDER_NAMES, providerOf } from '../shared/providers.ts'
import { checkStart, isRemoteId, otherMachines, ownId, readRemote, remoteSessions, sendRemote, startThere } from './remotemail.ts'
import { remoteName } from './remote.ts'
import { arrive, discard, findFiles, stage } from './mailfiles.ts'

export const MAX_DEPTH = 2      // a top session, its children, and theirs
export const MAX_CHILDREN = 8   // children of one session that are not archived

type Ctx = {
  sessions: Map<string, Session>
  create(o: { cwd: string; title: string; provider?: string | null; model?: string | null; effort?: string | null; permissionMode: PermissionMode; flags?: string[]; parentId: string | null; workspace?: string | null }): Session
  workspace(m: SessionMeta): { id: string; name: string }
  hidden(s: Session, parts: Part[]): { hidden?: string; tasks?: string[] }
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  cacheGuard(): number
  // Your settings for interrupts: on (parents may interrupt), critical (past an item marked critical).
  interrupts(): { on: boolean; critical: boolean }
}
let ctx: Ctx

// Call it before a handed-on session can send its first event.
export function startMail(c: Ctx) {
  ctx = c
  // Messages the last server left waiting go once the server is up (sending needs
  // what index.ts sets up further down).
  setImmediate(() => {
    for (const s of c.sessions.values()) {
      for (const m of s.meta.mail ?? []) delete m.step
      flushMail(s)
    }
  })
  setInterval(waitNotes, 60_000).unref()
}

export const MAIL_TOOLS = ['list_sessions', 'spawn_session', 'start_session', 'send_message', 'reply', 'edit_queue', 'set_inbox', 'read_session', 'stop_session', 'archive_session']
const isMailTool = (name: string) => MAIL_TOOLS.some((t) => name === `mcp__codinger__${t}`)

const busy = (m: SessionMeta) => m.status === 'working' || m.status === 'permission' || m.compacting
const metaOf = (id: string | null | undefined) => id ? ctx.sessions.get(id)?.meta : undefined
const workers = () => [...ctx.sessions.values()].map((s) => s.meta).filter((m) => m.kind === 'worker')
const childrenOf = (id: string) => workers().filter((m) => m.parentId === id)
// Codinger's own words, not a message that a session wrote.
const isNote = (m: Pick<Mail, 'idle' | 'decided' | 'waits'>) => !!(m.idle || m.decided || m.waits)
// In other workspaces, and not parent and child: a message between them needs your OK.
const apart = (a: SessionMeta, b: SessionMeta) => ctx.workspace(a).id !== ctx.workspace(b).id && !relation(a, b)
// A message now would write more to the cache again than the size in Settings allows without asking.
export function isCold(m: SessionMeta): boolean {
  const guard = ctx.cacheGuard(), left = cacheLeft(m, Date.now(), knownTtl(workers()))
  return !!guard && m.context.used >= guard && left != null && left <= 0
}

// What b is to a.
function relation(a: SessionMeta, b: SessionMeta): 'parent' | 'child' | null {
  return b.parentId === a.id ? 'child' : a.parentId === b.id ? 'parent' : null
}

function depth(m: SessionMeta): number {
  let d = 0
  for (let p = metaOf(m.parentId); p && d < 10; p = metaOf(p.parentId)) d++
  return d
}

function isAncestor(id: string, m: SessionMeta): boolean {
  for (let p = metaOf(m.parentId), n = 0; p && n < 10; p = metaOf(p.parentId), n++) if (p.id === id) return true
  return false
}

// May `id` read that session without the user's OK? The same reach as a message: any session of its
// workspace, its parent, and its descendants (read_session; on disk: server/readguard.ts).
export const readsFreely = (id: string, target: SessionMeta) => { const me = metaOf(id); return id === target.id || (!!me && (!apart(me, target) || isAncestor(id, target))) }

// A session id as a tool got it: with or without the @ the header shows (@7ef1aff9).
// An id with this machine's name in front ("<machine>~<id>") is a session here too.
export const sessionKey = (id: unknown) => ownId(String(id ?? '').trim().replace(/^@/, ''))

function session(id: unknown): Session {
  const s = ctx.sessions.get(sessionKey(id))
  if (!s || s.meta.kind !== 'worker') throw new Error(`No session "${id}". Call list_sessions.`)
  return s
}

// Why `to` does not take a message from `from`, if it does not. A reply always goes:
// the receiver wrote first.
function refusal(from: SessionMeta, to: SessionMeta, reply = false): string | null {
  if (to.id === from.id) return 'That is your own session.'
  // Any session can ask to write to an archived one (post() holds it for your OK). Its parent
  // can do so only while it has room for one more child that is not archived.
  if (to.archived && relation(from, to) === 'child' && childrenOf(from.id).filter((c) => !c.archived).length >= MAX_CHILDREN) return `"${to.title}" is archived, and you have ${MAX_CHILDREN} children that are not archived, the most there can be. Ask the user to archive the ones that are done.`
  if (reply || relation(from, to)) return null
  // The inbox is open unless the session narrowed it with set_inbox.
  const f = to.mailFilter
  if (!f || f.mode === 'any' || (f.mode === 'only' && f.ids?.includes(from.id))) return null
  return `"${to.title}" (${to.id}) closed its inbox: it takes messages only from ${f.mode === 'only' ? 'its parent, its children and the sessions it named' : 'its parent and its children'}.`
}

// reply: an answer to a message the receiver sent, which goes to another workspace without your OK.
// remote: from a session on another machine, whose user said yes on that machine already.
function post(to: Session, m: Omit<Mail, 'id' | 'ts'>, reply = false, remote = false): Mail {
  const mail: Mail = { ...m, id: `m${randomUUID().slice(0, 7)}`, ts: Date.now() }
  // A message to an archived session, to another workspace, or to an expired cache waits for your
  // yes or no, in the sender's session too.
  if (to.meta.archived && !isNote(m)) {
    mail.held = mail.reopens = true
    void ctx.push({ title: m.title, body: `Asks to write to archived "${excerpt(to.meta.title, 40)}": ${excerpt(m.text, 90)}`, session: m.from })
  } else if (!isNote(m) && !reply && metaOf(m.from) && apart(metaOf(m.from)!, to.meta)) {
    // To another workspace: it waits for your yes or no, in the sender's session too.
    mail.held = mail.cross = true
    void ctx.push({ title: m.title, body: `Asks to write to "${excerpt(to.meta.title, 40)}" in workspace ${ctx.workspace(to.meta).name}: ${excerpt(m.text, 90)}`, session: m.from })
  } else if (!m.decided && !remote && isCold(to.meta)) {
    // An idle note waits too: it would also write the parent's whole context to the cache again.
    mail.held = mail.cold = true
    void ctx.push({ title: m.title, body: m.idle || m.waits ? `${m.idle ? 'Is idle' : 'A message to it waits long'}. The note to "${excerpt(to.meta.title, 40)}" waits: its cache expired.` : `Asks to write to "${excerpt(to.meta.title, 40)}", whose cache expired: ${excerpt(m.text, 80)}`, session: m.from })
  } else if (!isNote(m) && (to.meta.mailRun?.[m.from] ?? 0) >= MAX_RUN) mail.held = true
  if (!isNote(m) && metaOf(m.from)?.parentId === to.meta.id) mail.step = true
  to.meta.mail = [...to.meta.mail ?? [], mail]
  ctx.changed()
  flushMail(to)
  return mail
}

// A message from a session on another machine (server/remotemail.ts): from is "<machine>~<its id>";
// machine: its name and its key in the sharing settings. The route checked that it may go in.
// reopen: you said yes there to a message to an archived session, so it leaves the archive.
// What the sender hears of it; an error when the receiver does not take it.
export function postRemote(to: Session, from: string, title: string, text: string, o: { machine: { name: string; key: string }; reopen?: boolean; replyTo?: { id: string; text: string }; files?: { name: string; src: Buffer }[] }): string {
  if (to.meta.kind !== 'worker') throw new Error(`No session ${to.meta.id}`)
  if (!text.trim()) throw new Error('The message is empty')
  if (to.meta.archived && !o.reopen) throw new Error(`"${to.meta.title}" is archived. The user can take it out of the archive on that machine.`)
  const why = refusal({ id: from, parentId: null } as unknown as SessionMeta, to.meta)
  if (why) throw new Error(why)
  const files = stage(o.files ?? [])
  if (to.meta.archived) to.meta.archived = false // post() saves it
  return sent(to, post(to, { from, title: title || o.machine.name, text, machine: o.machine, ...(o.replyTo ? { replyTo: o.replyTo } : {}), ...(files.length ? { files } : {}) }, true, true))
}

// Codinger's note to a session (server/remotemail.ts: your answer about its message to another machine).
export const noteTo = (s: Session, text: string) => { post(s, { from: s.meta.id, title: s.meta.title, text, decided: true }) }
// Codinger's note to a lead about its child (server/board.ts: the child waits for the user's permission).
export const noteFrom = (to: Session, from: Session, text: string) => { post(to, { from: from.meta.id, title: from.meta.title, text, decided: true }) }

// What the sender hears of its message.
// A child's prompt cache: a message after it expires writes the whole context to the cache again.
function cacheOf(m: SessionMeta): string {
  const left = cacheLeft(m, Date.now(), knownTtl(workers()))
  return left == null ? 'empty' : left > 0 ? `warm for ${Math.ceil(left / 60_000)} more min` : 'expired'
}

function sent(to: Session, m: Mail): string {
  const t = `"${to.meta.title}"`
  return (
    m.cross ? `Held for the user's OK as \`${m.id}\`: ${t} is in another workspace ("${ctx.workspace(to.meta).name}"). The user sees your message in your session and says yes or no. Do not send it again, and do not wait for the answer: go on with other work. After a yes, ${t} gets the message. After a no, you get a message that says so.`
    : m.reopens ? `Held for the user's OK as \`${m.id}\`: ${t} is archived. The user sees your message in your session and says yes or no. Do not send it again, and do not wait for the answer: go on with other work. After a yes, ${t} leaves the archive with its whole context and gets the message, and you hear from it as usual. After a no, you get a message that says so.`
    : m.cold ? `Held for the user's OK as \`${m.id}\`: the prompt cache of ${t} expired, so a message writes its whole context to the cache again, at full price. The user sees your message in your session and says yes or no. Do not send it again, and do not wait for the answer: go on with other work. After a yes, or when ${t} has a warm cache again, it gets the message. After a no, you get a message that says so.`
    : m.held ? `Held for the user's OK as \`${m.id}\`: ${t} got ${MAX_RUN} messages in a row from you, and the user wrote in neither session since. Ask the user to press Send on it in ${t}.`
    : m.step ? `Sent to ${t} as \`${m.id}\`. It goes in at your next tool call, or when your turn ends: then it also tells ${t} that you are idle.`
    : to.meta.pendingCritical && to.meta.mail?.some((x) => x.id === m.id) ? `Waiting as \`${m.id}\`: ${t} has an item marked critical open for the user. Nothing goes in before the user's next message there; yours goes in with it. This is the only delivery there is until then.`
    : to.meta.mail?.some((x) => x.id === m.id) ? `Queued as \`${m.id}\`: ${t} is in the middle of a turn, and gets it when the turn ends. Until then you can change it or take it back with edit_queue.`
    : `Delivered to ${t} as \`${m.id}\`.`)
}

// A message just posted; interrupt: the sender asked it to go into the receiver's turn.
function deliver(to: Session, m: Mail, interrupt: boolean): string {
  if (!interrupt || !to.meta.mail?.includes(m)) return sent(to, m)
  return nowText(to, interruptWith(to, [m]), [m])
}

// Send the messages waiting for a session, in one turn, if it is between turns.
// An item marked critical holds them for the user's next message there (takeMail).
export function flushMail(s: Session) {
  if (busy(s.meta) || s.meta.archived || s.meta.pendingCritical) return
  // Its cache is warm again (you wrote there, for example): the reason to ask is gone.
  if (!isCold(s.meta)) for (const m of s.meta.mail ?? []) if (m.cold) { m.held = false; delete m.cold; answered(m, true) }
  const parts = takeMail(s)
  if (parts.length) s.send(parts, { from: 'mail', ...ctx.hidden(s, parts) })
}

// The messages ready to go in, taken off the session's list. now: you pressed Send, so a
// child's message that waits for its next step goes too.
export function takeMail(s: Session, now = false): Part[] {
  const waits = (m: Mail) => !!m.held || (!!m.step && !now)
  const ready = (s.meta.mail ?? []).filter((m) => !waits(m))
  if (!ready.length) return []
  s.meta.mail = s.meta.mail!.filter(waits)
  return partsOf(s, ready)
}

// Messages taken off a session's list, as the parts that go in. interrupt: they go into its turn.
function partsOf(s: Session, ready: Mail[], interrupt = false): Part[] {
  const run = { ...s.meta.mailRun }
  for (const m of ready) if (!isNote(m)) run[m.from] = (run[m.from] ?? 0) + 1
  s.meta.mailRun = run
  if (ready.some((m) => !isNote(m) && m.from === s.meta.parentId)) s.meta.parentWaits = true
  const parts: Part[] = ready.map((m) => {
    const f = metaOf(m.from)
    const rel = f && relation(s.meta, f)
    return { kind: 'mail', text: m.text, id: m.id, from: m.from, title: f?.title ?? m.title, ...(rel ? { relation: rel } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.idle ? { idle: true } : {}), ...(m.decided ? { decided: true } : {}), ...(m.endTurn ? { endTurn: true } : {}), ...(m.waits ? { waits: true } : {}), ...(interrupt ? { interrupt: true } : {}), ...(m.files?.length ? { files: arrive(s.meta.cwd, m.files) } : {}) }
  })
  ctx.changed()
  return parts
}

// A child's messages to its parent that wait for its next step.
const stepping = (s: Session) => {
  const parent = s.meta.parentId ? ctx.sessions.get(s.meta.parentId) : undefined
  return { parent, waiting: parent?.meta.mail?.filter((m) => m.step && m.from === s.meta.id) ?? [] }
}

// The session called a tool: it goes on, so its messages to its parent go now. Loading a
// tool's schema is not a step.
export function stepped(s: Session, toolNames: string[]) {
  if (!toolNames.some((n) => !isMailTool(n) && n !== 'ToolSearch')) return
  const { parent, waiting } = stepping(s)
  if (!parent || !waiting.length) return
  for (const m of waiting) delete m.step
  ctx.changed()
  flushMail(parent)
}

// A turn ended and nothing started another: its parent hears it is idle, in its last message
// to the parent if there is one, else in a note if the parent sent it work. An item marked
// critical stops the child until the user answers it, so its parent hears of each new one even
// when it sent the child no work.
export function turnEnded(s: Session) {
  const { parent, waiting } = stepping(s)
  const critical = parent && !parent.meta.archived && !busy(s.meta) ? criticalNews(s.meta) : null
  if (parent && waiting.length) {
    for (const m of waiting) delete m.step
    if (!busy(s.meta)) {
      const last = waiting.at(-1)!
      last.endTurn = true
      if (critical) last.text += `\n\n(${critical})`
      else if (s.meta.pendingAsks) last.text += '\n\n(It left questions for the user.)'
      s.meta.parentWaits = false
    }
    ctx.changed()
    flushMail(parent)
    return
  }
  if ((!s.meta.parentWaits && !critical) || busy(s.meta)) return
  s.meta.parentWaits = false
  if (parent && !parent.meta.archived) post(parent, { from: s.meta.id, title: s.meta.title, text: critical ?? (s.meta.pendingAsks ? 'It left questions for the user.' : ''), idle: true })
  else ctx.changed()
}

// The note to a parent about the child's items marked critical that it did not hear of yet,
// and marks them as told; null when there is none.
function criticalNews(m: SessionMeta): string | null {
  const items = m.criticalItems ?? []
  const told = new Set(m.criticalTold ?? [])
  const fresh = items.filter((i) => !told.has(i.key))
  if (!fresh.length) return null
  m.criticalTold = [...told, ...fresh.map((i) => i.key)].slice(-50)
  const names = items.map((i) => `"${excerpt(i.label, 100)}"`).join(', ')
  return `It left ${items.length === 1 ? 'an item' : `${items.length} items`} marked critical for the user: ${names}. It stops there, and takes no messages before the user answers.`
}

// You wrote in a session: messages between it and any other start a new run.
export function userWrote(s: Session) {
  let n = s.meta.mailRun ? 1 : 0
  s.meta.mailRun = undefined
  for (const m of workers()) if (m.mailRun?.[s.meta.id]) { delete m.mailRun[s.meta.id]; n++ }
  if (n) ctx.changed()
}

// ---- interrupts and the queue -------------------------------------------

// A message waits this long before its sender hears once that it still waits.
export const WAIT_NOTE = 10 * 60_000

const agentName = (m: SessionMeta) => PROVIDER_NAMES[providerOf(m)]?.name ?? providerOf(m)
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`
const ago = (ms: number) => ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : minutes(ms)

// Why `from` may not send into the turn of `to` now; null when it may. A message that cannot go now
// for a reason the user decides (an item marked critical, a hold for the user's OK) still waits;
// these are the reasons it does not go at all.
function noInterrupt(from: SessionMeta, to: Session): string | null {
  if (!isAncestor(from.id, to.meta)) return 'Only a parent can interrupt: you can interrupt only your own children and their children. Send it without interrupt; it goes in when the turn ends.'
  if (!ctx.interrupts().on) return 'The user turned off interrupts from parents in Settings. Send it without interrupt; it goes in when the turn ends.'
  if (busy(to.meta) && providerOf(to.meta) !== 'claude') return `"${to.meta.title}" runs on ${agentName(to.meta)}, which cannot read a message during a turn: it gets one only when the turn ends. Send it without interrupt and let the turn end, if you can. If the turn wastes much time or money on old instructions, stop it with stop_session and give the message there: a stop cancels the tool call that runs now, and keeps the context and the changed files.`
  return null
}

// Messages from one sender that go into the session's turn now (or in at once when it is between
// turns). A message held for the user's OK stays held; an item marked critical holds them all,
// unless your settings let an interrupt go past it. What goes in shows in the session as a
// message sent during its turn.
function interruptWith(s: Session, mails: Mail[]): Mail[] {
  const left = (s.meta.mail ?? []).filter((m) => mails.includes(m) && !m.held && !m.read)
  if (!left.length || s.meta.archived) return []
  if (!busy(s.meta)) {
    if (s.meta.pendingCritical && !ctx.interrupts().critical) return []
    if (!s.meta.pendingCritical) { flushMail(s); return left.filter((m) => !s.meta.mail?.includes(m)) }
  }
  s.meta.mail = s.meta.mail!.filter((m) => !left.includes(m))
  const parts = partsOf(s, left, busy(s.meta))
  s.send(parts, { from: 'mail', ...ctx.hidden(s, parts) })
  return left
}

// What the sender hears of messages it sent into a turn.
function nowText(to: Session, gone: Mail[], asked: Mail[]): string {
  const t = `"${to.meta.title}"`, ids = (l: Mail[]) => l.map((m) => `\`${m.id}\``).join(', ')
  const stay = asked.filter((m) => !gone.includes(m))
  const why = to.meta.archived ? `${t} is archived; a message to it waits for the user's OK.`
    : to.meta.pendingCritical ? `${t} has an item marked critical open for the user, and takes nothing before the user's next message there.`
    : 'It waits for the user\'s OK.'
  return [
    gone.length ? `Sent ${ids(gone)} into the turn of ${t}: it reads ${gone.length === 1 ? 'it' : 'them'} with its next tool result, as a message from the user during a turn. Its turn goes on; nothing is lost.${to.meta.status === 'permission' ? ' It waits for the user\'s permission on a tool call now, so it reads your message after the user answers.' : ''}` : '',
    stay.length ? `${ids(stay)} still ${stay.length === 1 ? 'waits' : 'wait'}: ${why}` : '',
  ].filter(Boolean).join(' ')
}

// The messages of one sender that wait for a session, by id; all of them for ids "all".
function ownQueued(to: Session, from: string, ids: unknown): Mail[] {
  const mine = (to.meta.mail ?? []).filter((m) => m.from === from && !m.read && !isNote(m))
  if (ids === 'all') return mine
  const want = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').replace(/`/g, '').trim()).filter(Boolean)
  if (!want.length) throw new Error('Give ids: the ids of your messages that wait (action list shows them).')
  const missing = want.filter((x) => !mine.some((m) => m.id === x))
  if (missing.length) throw new Error(`No message ${missing.map((x) => `\`${x}\``).join(', ')} of yours waits for "${to.meta.title}". A message that reached the session cannot change. Call edit_queue with action list.`)
  return mine.filter((m) => want.includes(m.id))
}

// Why a message waits, in the sender's words.
function waitReason(to: Session, m: Mail): string {
  if (m.cross) return 'it waits for the user\'s OK (another workspace)'
  if (m.reopens) return 'it waits for the user\'s OK (the session is archived)'
  if (m.cold) return 'it waits for the user\'s OK (an expired prompt cache)'
  if (m.held) return `it waits for the user's OK (${MAX_RUN} messages in a row)`
  if (to.meta.pendingCritical && !busy(to.meta)) return 'the session has an item marked critical open for the user'
  return 'the session is in a turn'
}

// What a turn is doing now, for a sender that waits.
function turnText(to: Session, now = Date.now()): string {
  const m = to.meta
  if (!busy(m)) return m.pendingCritical ? `It is between turns, with an item marked critical open for the user: it takes nothing before the user's next message there.` : 'It is between turns.'
  const since = to.turnFrom ? `has been in one turn for ${minutes(now - to.turnFrom)}` : 'is in a turn'
  const io = to.lastIo ? `; its last input or output was ${ago(now - to.lastIo)} ago` : ''
  return `It ${since}${io}${m.status === 'permission' ? ', and it waits for the user\'s permission on a tool call' : m.compacting ? ', and it compacts its context now' : ''}.`
}

// Once a message has waited WAIT_NOTE, its sender hears it once, with what the receiver does, so
// that it can decide to interrupt, change or take back the message. One note for each sender and
// receiver. Not for messages held for your OK (the sender heard of that), a child's message that
// waits for its next step, notes, or messages from another machine.
function waitNotes() {
  const now = Date.now()
  for (const s of ctx.sessions.values()) {
    const due = new Map<string, Mail[]>()
    for (const m of s.meta.mail ?? []) {
      if (isNote(m) || m.read || m.quiet || m.warned || m.held || m.step || m.machine || now - m.ts < WAIT_NOTE) continue
      if (!busy(s.meta) && !s.meta.pendingCritical) continue
      due.set(m.from, [...due.get(m.from) ?? [], m])
    }
    for (const [from, list] of due) {
      for (const m of list) m.warned = true
      const sender = ctx.sessions.get(from)
      if (!sender || sender.meta.kind !== 'worker' || sender.meta.archived) continue
      post(sender, { from: s.meta.id, title: s.meta.title, text: waitText(sender, s, list, now), waits: true })
    }
    if (due.size) ctx.changed()
  }
}

function waitText(sender: Session, to: Session, list: Mail[], now: number): string {
  const t = `"${to.meta.title}" (\`${to.meta.id}\`)`
  const head = list.length === 1
    ? `Your message \`${list[0].id}\` to ${t} has waited ${minutes(now - list[0].ts)}.`
    : `Your messages ${list.map((m) => `\`${m.id}\``).join(', ')} to ${t} have waited up to ${minutes(now - Math.min(...list.map((m) => m.ts)))}.`
  const mine = isAncestor(sender.meta.id, to.meta)
  const critical = !busy(to.meta) && !!to.meta.pendingCritical
  const advice = critical
    ? (mine && ctx.interrupts().on && ctx.interrupts().critical ? 'If it cannot wait, call edit_queue with action send_now: the user\'s settings let a parent\'s message go past the item.' : 'Tell the user that it waits for an answer there, if that matters for your work.')
    : !mine ? 'Only its parent can make it read a message now.'
    : !ctx.interrupts().on ? 'The user turned off interrupts from parents in Settings.'
    : providerOf(to.meta) !== 'claude' ? `It runs on ${agentName(to.meta)}, which cannot read a message during a turn. If it wastes much time or money on old instructions, stop its turn with stop_session; else wait.`
    : 'If the message cannot wait (it corrects an instruction the session works on now, or the user waits on a result), call edit_queue with action send_now: it goes into the turn now, and no work is lost. If it can wait (a thank-you, a note for later), do nothing.'
  return `${head} ${turnText(to, now)} ${advice} To change or take back a message, use edit_queue. You hear this once for each message.`
}

// You changed the text of a message that waits, on the receiver's page. Its sender hears it.
export function userEdit(s: Session, id: string, text: string) {
  const m = s.meta.mail?.find((x) => x.id === id && !x.read)
  if (!m) throw new Error('That message is not waiting any more')
  if (isNote(m)) throw new Error('That is a note from Codinger')
  if (!text.trim()) throw new Error('The message is empty')
  if (text === m.text) return
  m.text = text
  m.edited = Date.now()
  ctx.changed()
  const sender = ctx.sessions.get(m.from)
  if (sender && sender.meta.kind === 'worker' && !sender.meta.archived) post(sender, { from: s.meta.id, title: s.meta.title, text: `The user changed the text of your message \`${m.id}\` to "${s.meta.title}", which still waits. It now says:\n\n${text}`, decided: true })
}

// You pressed Send now on a message that waits: it goes into the session's turn, as your own
// message during a turn does.
export function userNow(s: Session, id: string) {
  const m = s.meta.mail?.find((x) => x.id === id && !x.read)
  if (!m) throw new Error('That message is not waiting any more')
  if (m.held) throw new Error('That message waits for your OK: press Send in its card')
  if (busy(s.meta) && providerOf(s.meta) !== 'claude') throw new Error(`${agentName(s.meta)} cannot read a message during a turn`)
  if (s.meta.pendingCritical && !busy(s.meta)) throw new Error('Comment on the item marked critical first')
  if (!busy(s.meta)) { flushMail(s); return }
  s.meta.mail = s.meta.mail!.filter((x) => x !== m)
  const parts = partsOf(s, [m], true)
  s.send(parts, { from: 'mail', ...ctx.hidden(s, parts) })
}

// The sender's session keeps what became of a message that waited for your OK, so its
// transcript shows it as sent or not sent. Only the latest 50.
function answered(m: Mail, sent: boolean) {
  const sender = ctx.sessions.get(m.from)
  if (!sender) return
  const all = Object.entries({ ...sender.meta.sendAnswers, [m.id]: sent })
  sender.meta.sendAnswers = Object.fromEntries(all.slice(-50))
}

// Your OK for a held message (it starts a new run from its sender), or its removal. A message
// to an archived session: a yes takes the session out of the archive. The sender of one, or of a
// message to an expired cache, hears a no, and hears a yes only if you wrote a note: after a
// yes, it hears from the session as usual.
export function release(s: Session, id: string, send: boolean, note = '') {
  const m = s.meta.mail?.find((x) => x.id === id)
  if (!m) throw new Error('No such message')
  // A request to read this session: it never goes in here. A yes sends the transcript to the reader.
  if (m.read) {
    answered(m, send)
    s.meta.mail = s.meta.mail!.filter((x) => x !== m)
    ctx.changed()
    const reader = ctx.sessions.get(m.from), words = note.trim()
    if (!reader || reader.meta.archived) return
    const said = send
      ? `The user said yes to your read \`${m.id}\` of "${s.meta.title}". Its last turns:\n\n${s.digest(m.read.maxChars, m.read.turns)}`
      : `The user said no to your read \`${m.id}\` of "${s.meta.title}". Do not ask again unless the user asks.`
    post(reader, { from: s.meta.id, title: s.meta.title, text: words ? `${said}\n\nThe user's note: ${words}` : said, decided: true })
    return
  }
  const asked = m.reopens || m.cross || m.cold
  if (asked) answered(m, send)
  if (send) {
    m.held = false
    if (m.reopens) s.meta.archived = false
    delete m.reopens
    delete m.cross
    delete m.cold
    s.meta.mailRun = { ...s.meta.mailRun, [m.from]: 0 }
  } else { s.meta.mail = s.meta.mail!.filter((x) => x !== m); discard(m.files) }
  ctx.changed()
  flushMail(s)
  const sender = ctx.sessions.get(m.from), words = note.trim()
  // You took back a message that waited for the end of the turn: its sender hears it too.
  if (!asked && !send && !isNote(m) && sender && sender.meta.kind === 'worker' && !sender.meta.archived) {
    post(sender, { from: s.meta.id, title: s.meta.title, text: `The user removed your message \`${m.id}\` to "${s.meta.title}" before it went in: it did not go.${words ? ` The user's note: ${words}` : ''} Do not send it again unless the user asks.`, decided: true })
    return
  }
  if (!asked || m.idle || !sender || sender.meta.archived || (send && !words)) return
  const said = send ? `The user said yes to your message \`${m.id}\` to "${s.meta.title}".` : `The user said no to your message \`${m.id}\` to "${s.meta.title}": it did not go. Do not send it again unless the user asks.`
  post(sender, { from: s.meta.id, title: s.meta.title, text: words ? `${said} The user's note: ${words}` : said, decided: true })
}

export function mailTools(id: string): Tool[] {
  const me = () => session(id)
  return [
    {
      name: 'list_sessions',
      description: 'Find other Codinger sessions (each a full Claude Code session with a name). Say what you look for: all filters you give must match. With no filter you get you, your parent, your children (archived too) and your siblings, then the sessions with the most recent activity, up to limit. Each line: id, title, directory, status, workspace, what it is to you, its context use and its prompt cache, parent and children, and only when they differ from the usual: archived, a closed inbox, and whether a message needs the user\'s OK (a session in another workspace that is not your parent or child). A message to a session whose cache expired writes its whole context to the cache again, at full price, and with a large context it waits for the user\'s OK: write to such a session only when you have something it needs, not only to thank it or to say that you got its message.',
      inputSchema: { type: 'object', properties: {
        query: { type: 'string', description: 'Words that must all be in the title, the id or the directory (any case).' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Exact session ids, for example to check an @ id the user gave.' },
        workspace: { type: 'string', description: 'A workspace name or id.' },
        folder: { type: 'string', description: 'A directory: the sessions that work in it or below it.' },
        is: { type: 'string', enum: ['family', 'children', 'any'], description: 'family: you, your parent, your children and your siblings. children: your children and their children. any (the default): no filter.' },
        status: { type: 'string', enum: ['busy', 'idle'], description: 'busy: in a turn now. idle: not in a turn.' },
        archived: { type: 'boolean', description: 'true: also archived sessions (by default only your archived children show).' },
        limit: { type: 'number', description: 'At most this many sessions (default 10, at most 50). The last line says how many more match.' },
        machine: { type: 'string', description: 'The name of another of the user\'s machines (a session on this machine with no filter lists them): the sessions there that this machine may see. Their ids are <machine>~<id>; send_message takes them. Omit it for the sessions on this machine.' },
      } },
      run: async ({ machine, query, ids, workspace, folder, is, status, archived, limit }) => {
        const m = me().meta
        const max = Math.max(1, Math.min(Number(limit) || 10, 50))
        const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const ws = String(workspace ?? '').trim().toLowerCase()
        const dir = folder ? path.resolve(String(folder).trim().replace(/^~(?=$|\/)/, os.homedir())) : ''
        const under = (cwd: string) => !dir || cwd === dir || cwd.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
        if (machine && String(machine) !== remoteName()) {
          // The other machine sends its whole list; the same filters apply here.
          const want = Array.isArray(ids) ? new Set(ids.map(String)) : null
          const there = (await remoteSessions(String(machine))).filter((x) => (!want || want.has(x.id)) &&
            words.every((w) => `${x.title}\n${x.id}\n${x.cwd}`.toLowerCase().includes(w)) &&
            (!ws || x.workspace.toLowerCase() === ws) && under(x.cwd) &&
            (status !== 'busy' || x.status === 'working' || x.status === 'permission') && (status !== 'idle' || (x.status !== 'working' && x.status !== 'permission')))
          const lines = there.slice(0, max).map((x) => JSON.stringify(x))
          if (!lines.length) lines.push('No session there matches.')
          if (there.length > max) lines.push(`${there.length - max} more match. Narrow the filters (query, workspace, folder, status), or raise limit.`)
          return lines.join('\n')
        }
        const want = Array.isArray(ids) ? new Set(ids.map(sessionKey)) : null
        const family = (x: SessionMeta) => x.id === m.id || !!relation(m, x) || (!!x.parentId && x.parentId === m.parentId)
        const filtered = !!(words.length || want || ws || dir || (is && is !== 'any') || status)
        const match = (x: SessionMeta) =>
          (!x.archived || archived === true || x.parentId === m.id || !!want?.has(x.id)) &&
          (!want || want.has(x.id)) &&
          words.every((w) => `${x.title}\n${x.id}\n${x.cwd}`.toLowerCase().includes(w)) &&
          (!ws || ctx.workspace(x).name.toLowerCase() === ws || ctx.workspace(x).id.toLowerCase() === ws) &&
          under(x.cwd) &&
          (is !== 'family' || family(x)) && (is !== 'children' || isAncestor(m.id, x)) &&
          (status !== 'busy' || busy(x)) && (status !== 'idle' || !busy(x))
        // You and your family first, then the most recent activity.
        const found = workers().filter(match).sort((a, b) => Number(family(b)) - Number(family(a)) || b.lastActivity - a.lastActivity)
        const lines = found.slice(0, max).map((x) => JSON.stringify({
          id: x.id, title: x.title, cwd: x.cwd, status: x.status, agent: providerOf(x), workspace: ctx.workspace(x).name,
          ...(x.id !== m.id && busy(x) && ctx.sessions.get(x.id)?.turnFrom ? { in_turn_for: minutes(Date.now() - ctx.sessions.get(x.id)!.turnFrom) } : {}),
          ...((n) => n ? { your_messages_waiting: n } : {})((x.mail ?? []).filter((y) => y.from === m.id && !y.read && !isNote(y)).length),
          ...(x.archived ? { archived: true } : {}),
          ...(x.id === m.id ? { you: true } : { is: relation(m, x) ?? (x.parentId && x.parentId === m.parentId ? 'sibling' : 'other') }),
          ...(x.id === m.id ? {} : { context: `${Math.round(x.context.used / 1000)}k of ${Math.round(x.context.window / 1000)}k tokens`, cache: cacheOf(x) }),
          ...(x.parentId ? { parent: x.parentId } : {}),
          ...((c) => c.length ? { children: c } : {})(childrenOf(x.id).filter((c) => !c.archived).map((c) => c.id)),
          ...(x.mailFilter?.mode === 'none' ? { inbox: 'parent and children' } : x.mailFilter?.mode === 'only' ? { inbox: `parent, children and ${x.mailFilter.ids?.join(', ')}` } : {}),
          ...(x.id !== m.id && refusal(m, x) ? { takes_messages_from_you: false } : {}),
          ...(x.id !== m.id && apart(m, x) ? { needs_user_ok: 'in another workspace' } : {}),
        }))
        if (!lines.length) lines.push(filtered ? 'No session matches. Try fewer or other filters.' : 'No sessions.')
        if (found.length > max) lines.push(`${found.length - max} more match. Narrow the filters (query, workspace, folder, is, status), or raise limit.`)
        const others = filtered ? [] : await otherMachines()
        if (others.length) lines.push(`Other machines: ${others.join(', ')}. Call list_sessions with machine to see the sessions there. messages: yes (it goes in at once), asks (it waits for the user's OK in your session first), closed (its inbox is closed).`)
        return lines.join('\n')
      },
    },
    {
      name: 'spawn_session',
      description: `Start a child session: a full Claude Code session with its own name, which the user can see and talk to in Codinger, and which you can message. Use it to delegate a large, separate piece of work (not for a quick search: use your own subagents for that). It gets your prompt as a message from you, and you hear when it ends its turn and is idle. Before you start one, look in list_sessions for a child of yours that already has the context for the work, archived or not, and send it a message instead; start a new one when that child's context is large or the work is unrelated. For children that work in the same git repository at the same time, make a git worktree for each one and start it there. At most ${MAX_CHILDREN} children; a child's child cannot start children.`,
      inputSchema: {
        type: 'object', required: ['title', 'prompt'],
        properties: {
          title: { type: 'string', description: 'Its name: 2 to 5 words' },
          prompt: { type: 'string', description: 'The work, with all the context it needs: it does not see your conversation' },
          cwd: { type: 'string', description: 'An existing directory, absolute or ~; yours by default' },
          agent: { type: 'string', enum: agentIds(), description: `The agent CLI it runs on. Omit it for your own (${providerOf(me().meta)}); choose another only when the work calls for it. On this machine: ${agentList()}` },
          effort: { type: 'string', description: 'How hard it thinks: low, medium, high, xhigh or max (the levels its agent and model take); omit for the default' },
          model: { type: 'string', description: `A model of that agent; omit for its default. claude: opus, sonnet, haiku or fable for the version Claude Code picks, or a full model ID (claude-opus-4-8) for one version.${agentModels()}` },
          browser: { type: 'boolean', description: BROWSER },
        },
      },
      run: ({ title, prompt, cwd, agent, model, effort, browser }) => {
        const m = me().meta
        if (depth(m) >= MAX_DEPTH) throw new Error('Your session is a child of a child, so it cannot start children. Do the work yourself, or ask your parent. For work that is separate from yours, start a new session with start_session.')
        if (childrenOf(id).filter((c) => !c.archived).length >= MAX_CHILDREN) throw new Error(`You have ${MAX_CHILDREN} children that are not archived, the most there can be. Ask the user to archive the ones that are done.`)
        if (!String(prompt ?? '').trim()) throw new Error('Give a prompt')
        const provider = agent ? String(agent) : providerOf(m)
        if (browser === true && provider !== 'claude') throw new Error(NO_BROWSER(provider))
        // Its permission mode is the parent's when both run on the same CLI; another CLI starts in its own default.
        const s = ctx.create({ cwd: String(cwd ?? '') || m.cwd, title: String(title ?? ''), provider, model: model ? String(model) : null, effort: effort ? String(effort) : null, permissionMode: provider === providerOf(m) ? m.permissionMode : 'default', ...(browser === true ? { flags: ['--chrome'] } : {}), parentId: id })
        post(s, { from: id, title: m.title, text: String(prompt) })
        return `Started \`${s.meta.id}\` ("${s.meta.title}") in ${s.meta.cwd}${browser === true ? ', with Claude in Chrome on' : ''}, with your prompt. You will hear when it ends its turn and is idle.`
      },
    },
    {
      name: 'start_session',
      description: `Start a new session that is not your child: for an offshoot that is separate from your work, which you do not need to know about or manage. (For work that you delegate and follow, use spawn_session.) It goes at the top level of your workspace and gets your prompt as a message from you. You do not hear when it ends its turn: write the prompt so that it does not report back to you. Any session can start one, a child's child too. By default the user sees a block in your session with Start and Do not start, and the session starts only after Start. Set approved only when the user told you to start this session: then it starts at once. With machine, it starts on another of the user's machines.`,
      inputSchema: {
        type: 'object', required: ['title', 'prompt'],
        properties: {
          title: { type: 'string', description: 'Its name: 2 to 5 words' },
          prompt: { type: 'string', description: 'The work, with all the context it needs: it does not see your conversation' },
          cwd: { type: 'string', description: 'An existing directory, absolute or ~; yours by default' },
          agent: { type: 'string', enum: agentIds(), description: `The agent CLI it runs on. Omit it for your own (${providerOf(me().meta)}). On this machine: ${agentList()}` },
          effort: { type: 'string', description: 'How hard it thinks: low, medium, high, xhigh or max; omit for the default' },
          model: { type: 'string', description: `A model of that agent; omit for its default. claude: opus, sonnet, haiku or fable, or a full model ID.${agentModels()}` },
          browser: { type: 'boolean', description: BROWSER },
          machine: { type: 'string', description: 'The name of another of the user\'s machines to start it on (list_sessions with no filter names them). Then give cwd too: a directory on that machine, as that machine writes it (C:\\Projects on Windows). agent must be there too. That machine\'s sharing settings must let this one write in your workspace. Omit it for this machine.' },
          approved: { type: 'boolean', description: 'true only when the user told you to start this session. Omit it to ask the user first.' },
        },
      },
      run: async ({ title, prompt, cwd, agent, model, effort, browser, approved, machine }) => {
        const m = me().meta
        if (!String(prompt ?? '').trim()) throw new Error('Give a prompt')
        if (!String(title ?? '').trim()) throw new Error('Give a title')
        const provider = agent ? String(agent) : providerOf(m)
        if (browser === true && provider !== 'claude') throw new Error(NO_BROWSER(provider))
        const far = String(machine ?? '').trim() === remoteName() ? '' : String(machine ?? '').trim()
        const dir = far ? await checkStart(far, String(cwd ?? '').trim(), provider) : path.resolve(String(cwd ?? '').trim().replace(/^~(?=$|\/)/, os.homedir()) || m.cwd)
        if (!far && (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())) throw new Error(`Not a directory: ${dir}`)
        const a: StartAsk = { id: `n${randomUUID().slice(0, 7)}`, ts: Date.now(), title: String(title).trim(), prompt: String(prompt), cwd: dir, provider, model: model ? String(model) : null, effort: effort ? String(effort) : null, ...(browser === true ? { browser: true } : {}), ...(far ? { machine: far } : {}) }
        if (approved === true) {
          const s = await startOne(me(), a)
          return `Started \`${s.id}\` ("${s.title}") in ${a.cwd}${far ? ` on ${far}` : ''}${a.browser ? ', with Claude in Chrome on' : ''}${s.problem ? `, but your prompt did not go: ${s.problem}. Send it with send_message; do not start the session again` : ', with your prompt'}. It is not your child: you do not hear when it ends its turn.`
        }
        // Keep the requests that wait, and the latest 50 answered ones.
        const all = m.starts ?? [], answered = all.filter((x) => x.started || x.dropped)
        m.starts = [...all.filter((x) => !(x.started || x.dropped) || answered.indexOf(x) >= answered.length - 49), a]
        ctx.changed()
        void ctx.push({ title: m.title, body: `Asks to start a new session "${excerpt(a.title, 40)}"${far ? ` on ${far}` : ''}: ${excerpt(a.prompt, 90)}`, session: id })
        return `Held for the user's OK as \`${a.id}\`: the user sees a block in your session with Start and Do not start. Do not ask again, and do not wait for the answer: go on with other work. After Start, the new session starts with your prompt. After Do not start, you get a message that says so.`
      },
    },
    {
      name: 'send_message',
      description: 'Send a message to another session. It goes in at once if the session is between turns, or when its turn ends. A session with an item marked critical for the user takes nothing before the user\'s next message there: yours goes in with it. Any session takes your messages, unless it closed its inbox with set_inbox (see list_sessions); your parent and your children always do. A message to an archived session waits for the user\'s OK: after a yes it takes the session out of the archive, and after a no you hear that it did not go. A message to a session in another workspace (not your parent or your child) also waits for the user\'s OK, as does a message to a session whose prompt cache expired, with a large context. A session on another of the user\'s machines has the id <machine>~<id> (from list_sessions with machine, or from a link the user gave): it goes in at once when that machine\'s sharing settings let this machine write in the receiver\'s workspace, or when the receiver wrote to you first; else it waits for the user\'s OK in your session, and goes after a yes. To answer a message you got, use reply.',
      inputSchema: { type: 'object', required: ['to', 'message'], properties: { to: { type: 'string', description: 'The session id; <machine>~<id> for a session on another machine' }, message: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'Paths of files to send with the message (absolute, or from your directory). The receiver gets a copy in its own directory, so you need not paste their content, and you may change or delete yours after. At most 20 files: 50 MB in all, or 8 MB to another machine.' }, interrupt: { type: 'boolean', description: 'true: it goes into the receiver\'s current turn now, as the user\'s own message during a turn: Claude Code reads it with its next tool result, and the turn goes on with no work lost. Only to your own children and their children, and only when they run on Claude Code (list_sessions shows each one\'s agent). Use it when a message that waits is now wrong (the user changed a decision, a priority, or a plan), or when the user waits on a result and the child works on something else. Do not use it for a thank-you, an answer to a question it did not ask, or a note that can wait for the end of its turn. An item marked critical for the user still holds it, unless the user\'s settings let it pass.' }, wait_note: { type: 'boolean', description: 'false: no note from Codinger when it waits more than 10 minutes. By default you hear once that it still waits, with what the receiver does, so that you can decide to interrupt, change or take it back (edit_queue).' } } },
      run: ({ to, message, files, interrupt, wait_note }) => {
        const key = sessionKey(to)
        if (isRemoteId(key)) {
          if (interrupt === true) throw new Error('A session on another machine cannot be interrupted. Send it without interrupt.')
          if (!String(message ?? '').trim()) throw new Error('Give a message')
          return sendRemote(me(), key, String(message), { files: findFiles(me().meta.cwd, files, true) })
        }
        const m = me().meta, s = session(to)
        const why = refusal(m, s.meta)
        if (why) throw new Error(why)
        if (!String(message ?? '').trim()) throw new Error('Give a message')
        const stop = interrupt === true ? noInterrupt(m, s) : null
        if (stop) throw new Error(stop)
        const found = findFiles(m.cwd, files)
        const copies = stage(found.map((f) => ({ name: f.name, src: f.abs })))
        return deliver(s, post(s, { from: id, title: m.title, text: String(message), ...(copies.length ? { files: copies } : {}), ...(wait_note === false ? { quiet: true } : {}) }), interrupt === true)
      },
    },
    {
      name: 'reply',
      description: "Answer a message from another session, by the message's id (the `m…` id in its header). The sender does not see your chat: what it should know goes in the reply. Both sessions show the reply.",
      inputSchema: { type: 'object', required: ['message_id', 'message'], properties: { message_id: { type: 'string' }, message: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'Paths of files to send with the message (absolute, or from your directory). The receiver gets a copy in its own directory, so you need not paste their content, and you may change or delete yours after. At most 20 files: 50 MB in all, or 8 MB to another machine.' }, interrupt: { type: 'boolean', description: 'true: it goes into the receiver\'s current turn now, as the user\'s own message during a turn: Claude Code reads it with its next tool result, and the turn goes on with no work lost. Only to your own children and their children, and only when they run on Claude Code (list_sessions shows each one\'s agent). Use it when a message that waits is now wrong (the user changed a decision, a priority, or a plan), or when the user waits on a result and the child works on something else. Do not use it for a thank-you, an answer to a question it did not ask, or a note that can wait for the end of its turn. An item marked critical for the user still holds it, unless the user\'s settings let it pass.' }, wait_note: { type: 'boolean', description: 'false: no note from Codinger when it waits more than 10 minutes. By default you hear once that it still waits, with what the receiver does, so that you can decide to interrupt, change or take it back (edit_queue).' } } },
      run: ({ message_id, message, files, interrupt, wait_note }) => {
        const mid = String(message_id ?? '').replace(/`/g, '')
        let orig: Extract<Part, { kind: 'mail' }> | undefined
        for (const e of me().getEvents()) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'mail' && p.id === mid) orig = p
        if (!orig) throw new Error(`You got no message \`${mid}\`.`)
        if (isNote(orig)) throw new Error('That is a note from Codinger. Use send_message to write to the session.')
        if (isRemoteId(orig.from)) {
          if (interrupt === true) throw new Error('A session on another machine cannot be interrupted. Send it without interrupt.')
          if (!String(message ?? '').trim()) throw new Error('Give a message')
          return sendRemote(me(), orig.from, String(message), { replyTo: { id: mid, text: excerpt(orig.text, 400) }, files: findFiles(me().meta.cwd, files, true) })
        }
        const m = me().meta, s = session(orig.from)
        const why = refusal(m, s.meta, true)
        if (why) throw new Error(why)
        if (!String(message ?? '').trim()) throw new Error('Give a message')
        const stop = interrupt === true ? noInterrupt(m, s) : null
        if (stop) throw new Error(stop)
        const found = findFiles(m.cwd, files)
        const copies = stage(found.map((f) => ({ name: f.name, src: f.abs })))
        return deliver(s, post(s, { from: id, title: m.title, text: String(message), replyTo: { id: mid, text: excerpt(orig.text, 400) }, ...(copies.length ? { files: copies } : {}), ...(wait_note === false ? { quiet: true } : {}) }, true), interrupt === true)
      },
    },
    {
      name: 'edit_queue',
      description: 'See and change your messages that wait for another session on this machine: they wait while it is in a turn, has an item marked critical open for the user, or waits for the user\'s OK. A message that reached the session cannot change. Use it when the user changed a decision or a priority after you sent a message: replace or remove the old message, so that the session does not work on old instructions. Actions: list (your messages that wait, with why); remove (take back the messages in ids); replace (new text for the one message in ids, its files stay); flush (take back all of your messages to it); send_now (the messages in ids go into its turn now, as with interrupt on send_message: only to your own children and their children on Claude Code, and only for a message that cannot wait). The session\'s page shows each change.',
      inputSchema: { type: 'object', required: ['to', 'action'], properties: { to: { type: 'string', description: 'The session id' }, action: { type: 'string', enum: ['list', 'remove', 'replace', 'flush', 'send_now'] }, ids: { type: 'array', items: { type: 'string' }, description: 'The ids of your messages (`m…`), for remove, replace (one) and send_now' }, message: { type: 'string', description: 'The new text, for replace' } } },
      run: ({ to, action, ids, message }) => {
        if (isRemoteId(sessionKey(to))) throw new Error('edit_queue works only for sessions on this machine.')
        const m = me().meta, s = session(to), t = `"${s.meta.title}"`
        const who = `"${m.title}"`
        const ago_ = (x: Mail) => ago(Date.now() - x.ts)
        if (action === 'list') {
          const mine = ownQueued(s, id, 'all')
          const others = (s.meta.mail ?? []).filter((x) => x.from !== id && !x.read && !isNote(x)).length
          if (!mine.length) return `No message of yours waits for ${t}.${others ? ` ${others} from other sessions ${others === 1 ? 'waits' : 'wait'}.` : ''} ${turnText(s)}`
          return [
            `${mine.length} of your messages ${mine.length === 1 ? 'waits' : 'wait'} for ${t}, oldest first. ${turnText(s)}`,
            ...mine.map((x) => `- \`${x.id}\`, sent ${ago_(x)} ago${x.edited ? ', changed since' : ''}: ${waitReason(s, x)}. "${excerpt(x.text, 160)}"${x.files?.length ? ` (${x.files.length} ${x.files.length === 1 ? 'file' : 'files'}: ${x.files.map((f) => f.name).join(', ')})` : ''}`),
            ...(others ? [`${others} from other sessions also ${others === 1 ? 'waits' : 'wait'}.`] : []),
          ].join('\n')
        }
        if (action === 'remove' || action === 'flush') {
          const gone = ownQueued(s, id, action === 'flush' ? 'all' : ids)
          if (!gone.length) return `No message of yours waits for ${t}.`
          s.meta.mail = s.meta.mail!.filter((x) => !gone.includes(x))
          for (const x of gone) discard(x.files)
          for (const x of gone) if (x.reopens || x.cross || x.cold) answered(x, false)
          ctx.changed()
          s.notice(`${who} took back ${gone.length === 1 ? 'its message' : `${gone.length} of its messages`} that waited here: ${gone.map((x) => `"${excerpt(x.text, 60)}"`).join(', ')}.`)
          return `Took back ${gone.map((x) => `\`${x.id}\``).join(', ')}: ${t} never gets ${gone.length === 1 ? 'it' : 'them'}.`
        }
        if (action === 'replace') {
          const [x, ...more] = ownQueued(s, id, ids)
          if (more.length) throw new Error('replace takes one id.')
          const text = String(message ?? '')
          if (!text.trim()) throw new Error('Give the new text in message.')
          x.text = text
          x.edited = Date.now()
          ctx.changed()
          s.notice(`${who} changed its message that waits here: "${excerpt(text, 80)}".`)
          return `Changed \`${x.id}\`: ${t} gets the new text${x.files?.length ? ', with the same files' : ''}, ${waitReason(s, x) === 'the session is in a turn' ? 'when its turn ends' : `when it goes in (${waitReason(s, x)})`}.`
        }
        if (action === 'send_now') {
          const list = ownQueued(s, id, ids)
          const stop = noInterrupt(m, s)
          if (stop) throw new Error(stop)
          return nowText(s, interruptWith(s, list), list)
        }
        throw new Error('action must be list, remove, replace, flush or send_now.')
      },
    },
    {
      name: 'set_inbox',
      description: 'Choose which other sessions may send you messages. Your parent and your children always may. any (the default): every session. only: the sessions in ids. none: no others. Close it when you want quiet; open it again with any.',
      inputSchema: { type: 'object', required: ['mode'], properties: { mode: { type: 'string', enum: ['none', 'only', 'any'] }, ids: { type: 'array', items: { type: 'string' } } } },
      run: ({ mode, ids }) => {
        const m = me().meta
        if (mode === 'any') m.mailFilter = undefined
        else if (mode === 'only') {
          const list = (Array.isArray(ids) ? ids : []).map(sessionKey)
          const unknown = list.filter((x) => !metaOf(x) && !isRemoteId(x))
          if (unknown.length) throw new Error(`No sessions ${unknown.join(', ')}. Call list_sessions.`)
          if (!list.length) throw new Error('Give the ids')
          m.mailFilter = { mode: 'only', ids: list }
        } else m.mailFilter = { mode: 'none' }
        ctx.changed()
        return mode === 'any' ? 'Every session may now send you messages.' : mode === 'only' ? `Your parent, your children and ${(ids as string[]).join(', ')} may now send you messages.` : 'Only your parent and your children may now send you messages.'
      },
    },
    {
      name: 'read_session',
      description: "Read a condensed transcript of the last turns of another session: any session in your workspace, your parent, or your children (and their children) in any workspace. A read of another session in another workspace waits for the user's OK, and the transcript then comes to you in a message. A session on another of the user's machines has the id <machine>~<id>: you can read it when that machine shares its workspace with this machine (list_sessions with machine shows those sessions). Costs context: keep max_chars small.",
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: 'The session id; <machine>~<id> for a session on another machine' }, turns: { type: 'number', description: 'Turns to go back (default 1)' }, max_chars: { type: 'number', description: 'Default 3000' } } },
      run: ({ id: target, turns, max_chars }) => {
        const read = { turns: Math.max(1, Number(turns) || 1), maxChars: Math.min(Number(max_chars) || 3000, 20000) }
        if (isRemoteId(sessionKey(target))) return readRemote(sessionKey(target), read.turns, read.maxChars)
        const s = session(target)
        // The same reach as a message: in another workspace, except your parent and your
        // descendants, the read waits for the user's OK, as a held request in the other session.
        if (!apart(me().meta, s.meta) || isAncestor(id, s.meta)) return s.digest(read.maxChars, read.turns)
        const ws = ctx.workspace(s.meta).name
        const waiting = s.meta.mail?.find((m) => m.read && m.from === id)
        if (waiting) return `Held for the user's OK as \`${waiting.id}\`: you already asked to read "${s.meta.title}". Do not ask again: go on with other work.`
        const mail: Mail = { id: `m${randomUUID().slice(0, 7)}`, ts: Date.now(), from: id, title: me().meta.title, text: `Read the last ${read.turns === 1 ? 'turn' : `${read.turns} turns`}, up to ${read.maxChars} characters.`, read, held: true, cross: true }
        s.meta.mail = [...s.meta.mail ?? [], mail]
        ctx.changed()
        void ctx.push({ title: me().meta.title, body: `Asks to read "${excerpt(s.meta.title, 40)}" in workspace ${ws}`, session: id })
        return `Held for the user's OK as \`${mail.id}\`: "${s.meta.title}" is in another workspace ("${ws}"). The user sees your request in your session and says yes or no. Do not ask again, and do not wait for the answer: go on with other work. After a yes, you get the transcript in a message. After a no, you get a message that says so.`
      },
    },
    {
      name: 'stop_session',
      description: "Stop the turn one of your children (or their children) is in, like Esc in Claude Code, and optionally send it a message. A stop cancels the tool call that runs now (a command, an edit, a subagent); the context and the files it changed stay, and it can go on after your message. Use it rarely: to prevent damage (two sessions that change the same files, test windows on the user's desktop), or when a long turn wastes much time or money on old instructions and the child cannot read a message during a turn (it runs on another agent than Claude Code). For a child on Claude Code, send the message with interrupt instead: its turn goes on with your message, and nothing is lost.",
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, message: { type: 'string', description: 'What it should know: it goes in when the turn has stopped' } } },
      run: ({ id: target, message }) => {
        const s = session(target)
        if (!isAncestor(id, s.meta)) throw new Error('You can stop only your own children and their children.')
        const was = busy(s.meta)
        if (was) { s.interrupt(); s.notice(`"${me().meta.title}" stopped this turn.`, 'warn') }
        const done = was ? 'Stopped its turn.' : 'It was not in a turn.'
        if (!String(message ?? '').trim()) return done
        const why = refusal(me().meta, s.meta)
        return `${done} ${why ? `The message did not go: ${why}` : sent(s, post(s, { from: id, title: me().meta.title, text: String(message) }))}`
      },
    },
    {
      name: 'archive_session',
      description: "Archive one of your children (or their children), as the user does in the sidebar: its process ends, and it keeps its whole context. When a child's task is done, archive it, to keep the sidebar clean. If it left real questions for the user, leave it open. If it left only a routine question (for example \"may I restart?\"), ask the user that question in your own conversation, then archive the child. A message from you to your archived child can take it out of the archive again, if the user says yes.",
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      run: ({ id: target }) => {
        const s = session(target)
        if (!isAncestor(id, s.meta)) throw new Error('You can archive only your own children and their children.')
        if (s.meta.archived) return `"${s.meta.title}" is already archived.`
        if (busy(s.meta)) throw new Error(`"${s.meta.title}" is in a turn. Wait until it is idle, or stop it with stop_session first.`)
        s.meta.archived = true
        dropAsks(s.meta)
        s.stop()
        ctx.changed()
        return `Archived "${s.meta.title}". A message from its parent takes it out of the archive again, if the user says yes.`
      },
    },
  ]
}

// A session that `from` starts with start_session: not its child, in its workspace, with the
// prompt as a message from it. Same CLI: the same permission mode; another CLI: its own default.
// With machine, on that machine (server/remotemail.ts), and its id is "<machine>~<id>".
async function startOne(from: Session, a: StartAsk): Promise<{ id: string; title: string; problem?: string }> {
  const m = from.meta
  const o = { permissionMode: a.provider === providerOf(m) ? m.permissionMode : 'default' as PermissionMode, ...(a.browser ? { flags: ['--chrome'] } : {}) }
  if (a.machine) return startThere(from, { ...a, machine: a.machine }, o)
  const s = ctx.create({ cwd: a.cwd, title: a.title, provider: a.provider, model: a.model ?? null, effort: a.effort ?? null, ...o, parentId: null, workspace: m.workspace ?? null })
  post(s, { from: m.id, title: m.title, text: a.prompt })
  return { id: s.meta.id, title: s.meta.title }
}

// Your Start or Do not start on a session that s asked to start. s hears a no, and hears a
// yes only if you wrote a note, or if the prompt did not go. If the start fails, the request still waits.
const starting = new Set<string>()
export async function decideStart(s: Session, id: string, start: boolean, note = '') {
  const a = s.meta.starts?.find((x) => x.id === id)
  if (!a) throw new Error('No such request')
  if (a.started || a.dropped) throw new Error('You answered it already')
  if (starting.has(id)) throw new Error('It starts now')
  let said: string, problem = ''
  if (start) {
    starting.add(id)
    try {
      const n = await startOne(s, a)
      a.started = n.id
      problem = n.problem ?? ''
      said = `The user started your session \`${n.id}\` ("${n.title}")${a.machine ? ` on ${a.machine}` : ''}. It is not your child: you do not hear when it ends its turn.${problem ? ` But your prompt did not go: ${problem}. Send it with send_message.` : ''}`
    } finally { starting.delete(id) }
  } else {
    a.dropped = true
    said = `The user said no to your new session "${a.title}" (\`${a.id}\`): it did not start. Do not ask again unless the user asks.`
  }
  ctx.changed()
  const words = note.trim()
  if ((start && !words && !problem) || s.meta.archived) return
  post(s, { from: s.meta.id, title: s.meta.title, text: words ? `${said} The user's note: ${words}` : said, decided: true })
}

// The browser option of spawn_session and start_session: Claude Code's --chrome, kept in the
// session's flags, so it is on again each time the session restarts or resumes.
const BROWSER = 'true: it starts with Claude in Chrome on, so it gets the browser tools (mcp__claude-in-chrome__*) and works in the user\'s own Chrome, with the user\'s sign-ins. It stays on when the session restarts or resumes. Use it for work that needs a real browser: a site that blocks scripts and fetches, a page behind the user\'s sign-in, or a web app to check by hand. Only for agent claude. Omit it otherwise: the browser tools add to its context.'
const NO_BROWSER = (provider: string) => `browser needs agent claude: Claude in Chrome is a Claude Code feature, and ${PROVIDER_NAMES[provider as keyof typeof PROVIDER_NAMES]?.cli ?? provider} does not have it. Omit browser, or use agent claude.`

// The agent CLIs a session can start children on: the ones found here that Codinger can run.
const runnable = () => knownProviders().filter((p) => p.installed && p.runs)
const agentIds = () => [...new Set(['claude', ...runnable().map((p) => p.id)])]
const agentList = () => runnable().map((p) => `${p.id} (${PROVIDER_NAMES[p.id].name} through ${PROVIDER_NAMES[p.id].cli}${p.login === false ? ', not signed in' : ''})`).join(', ') || 'claude'
const agentModels = () => runnable().filter((p) => p.id !== 'claude' && p.models.length)
  .map((p) => ` ${p.id}: ${p.models.map((x) => x.id).join(', ')}${p.defaultModel ? ` (default ${p.defaultModel})` : ''}.`).join('')
