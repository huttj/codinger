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

import { randomUUID } from 'node:crypto'
import type { Mail, Part, PermissionMode, SessionMeta } from '../shared/types.ts'
import { MAX_RUN, excerpt } from '../shared/mail.ts'
import { cacheLeft, knownTtl } from '../shared/cache.ts'
import type { Session } from './session.ts'
import type { Tool } from './mcp.ts'
import { knownProviders } from './providers.ts'
import { PROVIDER_NAMES, providerOf } from '../shared/providers.ts'
import { isRemoteId, otherMachines, ownId, remoteSessions, sendRemote } from './remotemail.ts'
import { remoteName } from './remote.ts'
import { arrive, discard, findFiles, stage } from './mailfiles.ts'

export const MAX_DEPTH = 2      // a top session, its children, and theirs
export const MAX_CHILDREN = 8   // children of one session that are not archived

type Ctx = {
  sessions: Map<string, Session>
  create(o: { cwd: string; title: string; provider?: string | null; model?: string | null; effort?: string | null; permissionMode: PermissionMode; parentId: string }): Session
  workspace(m: SessionMeta): { id: string; name: string }
  hidden(s: Session, parts: Part[]): { hidden?: string; tasks?: string[] }
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  cacheGuard(): number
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
}

export const MAIL_TOOLS = ['list_sessions', 'spawn_session', 'send_message', 'reply', 'set_inbox', 'read_session', 'stop_session', 'archive_session']
const isMailTool = (name: string) => MAIL_TOOLS.some((t) => name === `mcp__codinger__${t}`)

const busy = (m: SessionMeta) => m.status === 'working' || m.status === 'permission' || m.compacting
const metaOf = (id: string | null | undefined) => id ? ctx.sessions.get(id)?.meta : undefined
const workers = () => [...ctx.sessions.values()].map((s) => s.meta).filter((m) => m.kind === 'worker')
const childrenOf = (id: string) => workers().filter((m) => m.parentId === id)
// Codinger's own words, not a message that a session wrote.
const isNote = (m: Pick<Mail, 'idle' | 'decided'>) => !!(m.idle || m.decided)
// In other workspaces, and not parent and child: a message between them needs your OK.
const apart = (a: SessionMeta, b: SessionMeta) => ctx.workspace(a).id !== ctx.workspace(b).id && !relation(a, b)
// A message now would write more to the cache again than the size in Settings allows without asking.
function isCold(m: SessionMeta): boolean {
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
    void ctx.push({ title: m.title, body: m.idle ? `Is idle. The note to "${excerpt(to.meta.title, 40)}" waits: its cache expired.` : `Asks to write to "${excerpt(to.meta.title, 40)}", whose cache expired: ${excerpt(m.text, 80)}`, session: m.from })
  } else if (!isNote(m) && (to.meta.mailRun?.[m.from] ?? 0) >= MAX_RUN) mail.held = true
  if (!isNote(m) && metaOf(m.from)?.parentId === to.meta.id) mail.step = true
  to.meta.mail = [...to.meta.mail ?? [], mail]
  ctx.changed()
  flushMail(to)
  return mail
}

// A message from a session on another machine (server/remotemail.ts): from is "<machine>~<its id>";
// machine: its name and its key in the sharing settings. The route checked that it may go in.
// What the sender hears of it; an error when the receiver does not take it.
export function postRemote(to: Session, from: string, title: string, text: string, o: { machine: { name: string; key: string }; replyTo?: { id: string; text: string }; files?: { name: string; src: Buffer }[] }): string {
  if (to.meta.kind !== 'worker') throw new Error(`No session ${to.meta.id}`)
  if (!text.trim()) throw new Error('The message is empty')
  if (to.meta.archived) throw new Error(`"${to.meta.title}" is archived. The user can take it out of the archive on that machine.`)
  const why = refusal({ id: from, parentId: null } as unknown as SessionMeta, to.meta)
  if (why) throw new Error(why)
  const files = stage(o.files ?? [])
  return sent(to, post(to, { from, title: title || o.machine.name, text, machine: o.machine, ...(o.replyTo ? { replyTo: o.replyTo } : {}), ...(files.length ? { files } : {}) }, true, true))
}

// Codinger's note to a session (server/remotemail.ts: your answer about its message to another machine).
export const noteTo = (s: Session, text: string) => { post(s, { from: s.meta.id, title: s.meta.title, text, decided: true }) }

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
    : to.meta.mail?.some((x) => x.id === m.id) ? `Queued as \`${m.id}\`: ${t} is in the middle of a turn, and gets it when the turn ends.`
    : `Delivered to ${t} as \`${m.id}\`.`)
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

// The messages ready to go in, taken off the session's list.
export function takeMail(s: Session): Part[] {
  const ready = (s.meta.mail ?? []).filter((m) => !m.held && !m.step)
  if (!ready.length) return []
  s.meta.mail = s.meta.mail!.filter((m) => m.held || m.step)
  const run = { ...s.meta.mailRun }
  for (const m of ready) if (!isNote(m)) run[m.from] = (run[m.from] ?? 0) + 1
  s.meta.mailRun = run
  if (ready.some((m) => !isNote(m) && m.from === s.meta.parentId)) s.meta.parentWaits = true
  const parts: Part[] = ready.map((m) => {
    const f = metaOf(m.from)
    const rel = f && relation(s.meta, f)
    return { kind: 'mail', text: m.text, id: m.id, from: m.from, title: f?.title ?? m.title, ...(rel ? { relation: rel } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.idle ? { idle: true } : {}), ...(m.decided ? { decided: true } : {}), ...(m.endTurn ? { endTurn: true } : {}), ...(m.files?.length ? { files: arrive(s.meta.cwd, m.files) } : {}) }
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
  if (!asked || m.idle || !sender || sender.meta.archived || (send && !words)) return
  const said = send ? `The user said yes to your message \`${m.id}\` to "${s.meta.title}".` : `The user said no to your message \`${m.id}\` to "${s.meta.title}": it did not go. Do not send it again unless the user asks.`
  post(sender, { from: s.meta.id, title: s.meta.title, text: words ? `${said} The user's note: ${words}` : said, decided: true })
}

export function mailTools(id: string): Tool[] {
  const me = () => session(id)
  return [
    {
      name: 'list_sessions',
      description: 'The other Codinger sessions (each a full Claude Code session with a name): id, title, directory, status, workspace, parent and children, what each is to you, its context use and its prompt cache, and whether it takes messages from you (every session does, unless it closed its inbox with set_inbox; a message to a session in another workspace waits for the user\'s OK). It also lists your archived children. A message to a session whose cache expired writes its whole context to the cache again, at full price, and with a large context it waits for the user\'s OK: write to such a session only when you have something it needs, not only to thank it or to say that you got its message.',
      inputSchema: { type: 'object', properties: { machine: { type: 'string', description: 'The name of another of the user\'s machines (the last entry lists them): the sessions there that this machine may see. Their ids are <machine>~<id>; send_message takes them. Omit it for the sessions on this machine.' } } },
      run: async ({ machine }) => {
        const m = me().meta
        if (machine && String(machine) !== remoteName()) return remoteSessions(String(machine))
        const others = await otherMachines()
        const list: Record<string, unknown>[] = workers().filter((x) => !x.archived || x.parentId === m.id).map((x) => ({
          id: x.id, title: x.title, cwd: x.cwd, status: x.status, workspace: ctx.workspace(x).name,
          ...(x.archived ? { archived: true } : {}),
          ...(x.id === m.id ? { you: true } : { is: relation(m, x) ?? (x.parentId && x.parentId === m.parentId ? 'sibling' : 'other') }),
          ...(x.id === m.id ? {} : { context: `${Math.round(x.context.used / 1000)}k of ${Math.round(x.context.window / 1000)}k tokens`, cache: cacheOf(x) }),
          parent: x.parentId, children: childrenOf(x.id).filter((c) => !c.archived).map((c) => c.id),
          inbox: x.mailFilter?.mode === 'none' ? 'parent and children' : x.mailFilter?.mode === 'only' ? `parent, children and ${x.mailFilter.ids?.join(', ')}` : 'any',
          ...(x.id === m.id ? {} : { takes_messages_from_you: !refusal(m, x) }),
          ...(x.id !== m.id && apart(m, x) ? { needs_user_ok: 'in another workspace' } : {}),
        }))
        if (others.length) list.push({ other_machines: others, note: 'Call list_sessions with machine to see the sessions there. messages: yes (it goes in at once), asks (it waits for the user\'s OK in your session first), closed (its inbox is closed).' })
        return list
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
        },
      },
      run: ({ title, prompt, cwd, agent, model, effort }) => {
        const m = me().meta
        if (depth(m) >= MAX_DEPTH) throw new Error('Your session is a child of a child, so it cannot start children. Do the work yourself, or ask your parent.')
        if (childrenOf(id).filter((c) => !c.archived).length >= MAX_CHILDREN) throw new Error(`You have ${MAX_CHILDREN} children that are not archived, the most there can be. Ask the user to archive the ones that are done.`)
        if (!String(prompt ?? '').trim()) throw new Error('Give a prompt')
        const provider = agent ? String(agent) : providerOf(m)
        // Its permission mode is the parent's when both run on the same CLI; another CLI starts in its own default.
        const s = ctx.create({ cwd: String(cwd ?? '') || m.cwd, title: String(title ?? ''), provider, model: model ? String(model) : null, effort: effort ? String(effort) : null, permissionMode: provider === providerOf(m) ? m.permissionMode : 'default', parentId: id })
        post(s, { from: id, title: m.title, text: String(prompt) })
        return `Started \`${s.meta.id}\` ("${s.meta.title}") in ${s.meta.cwd}, with your prompt. You will hear when it ends its turn and is idle.`
      },
    },
    {
      name: 'send_message',
      description: 'Send a message to another session. It goes in at once if the session is between turns, or when its turn ends. A session with an item marked critical for the user takes nothing before the user\'s next message there: yours goes in with it. Any session takes your messages, unless it closed its inbox with set_inbox (see list_sessions); your parent and your children always do. A message to an archived session waits for the user\'s OK: after a yes it takes the session out of the archive, and after a no you hear that it did not go. A message to a session in another workspace (not your parent or your child) also waits for the user\'s OK, as does a message to a session whose prompt cache expired, with a large context. A session on another of the user\'s machines has the id <machine>~<id> (from list_sessions with machine, or from a link the user gave): it goes in at once when that machine\'s sharing settings let this machine write in the receiver\'s workspace, or when the receiver wrote to you first; else it waits for the user\'s OK in your session, and goes after a yes. To answer a message you got, use reply.',
      inputSchema: { type: 'object', required: ['to', 'message'], properties: { to: { type: 'string', description: 'The session id; <machine>~<id> for a session on another machine' }, message: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'Paths of files to send with the message (absolute, or from your directory). The receiver gets a copy in its own directory, so you need not paste their content, and you may change or delete yours after. At most 20 files: 50 MB in all, or 8 MB to another machine.' } } },
      run: ({ to, message, files }) => {
        const key = sessionKey(to)
        if (isRemoteId(key)) {
          if (!String(message ?? '').trim()) throw new Error('Give a message')
          return sendRemote(me(), key, String(message), { files: findFiles(me().meta.cwd, files, true) })
        }
        const m = me().meta, s = session(to)
        const why = refusal(m, s.meta)
        if (why) throw new Error(why)
        if (!String(message ?? '').trim()) throw new Error('Give a message')
        const found = findFiles(m.cwd, files)
        const copies = stage(found.map((f) => ({ name: f.name, src: f.abs })))
        return sent(s, post(s, { from: id, title: m.title, text: String(message), ...(copies.length ? { files: copies } : {}) }))
      },
    },
    {
      name: 'reply',
      description: "Answer a message from another session, by the message's id (the `m…` id in its header). The sender does not see your chat: what it should know goes in the reply. Both sessions show the reply.",
      inputSchema: { type: 'object', required: ['message_id', 'message'], properties: { message_id: { type: 'string' }, message: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'Paths of files to send with the message (absolute, or from your directory). The receiver gets a copy in its own directory, so you need not paste their content, and you may change or delete yours after. At most 20 files: 50 MB in all, or 8 MB to another machine.' } } },
      run: ({ message_id, message, files }) => {
        const mid = String(message_id ?? '').replace(/`/g, '')
        let orig: Extract<Part, { kind: 'mail' }> | undefined
        for (const e of me().getEvents()) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'mail' && p.id === mid) orig = p
        if (!orig) throw new Error(`You got no message \`${mid}\`.`)
        if (isNote(orig)) throw new Error('That is a note from Codinger. Use send_message to write to the session.')
        if (isRemoteId(orig.from)) {
          if (!String(message ?? '').trim()) throw new Error('Give a message')
          return sendRemote(me(), orig.from, String(message), { replyTo: { id: mid, text: excerpt(orig.text) }, files: findFiles(me().meta.cwd, files, true) })
        }
        const m = me().meta, s = session(orig.from)
        const why = refusal(m, s.meta, true)
        if (why) throw new Error(why)
        if (!String(message ?? '').trim()) throw new Error('Give a message')
        const found = findFiles(m.cwd, files)
        const copies = stage(found.map((f) => ({ name: f.name, src: f.abs })))
        return sent(s, post(s, { from: id, title: m.title, text: String(message), replyTo: { id: mid, text: excerpt(orig.text) }, ...(copies.length ? { files: copies } : {}) }, true))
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
      description: "Read a condensed transcript of the last turns of another session: any session in your workspace, your parent, or your children (and their children) in any workspace. A read of another session in another workspace waits for the user's OK, and the transcript then comes to you in a message. Costs context: keep max_chars small.",
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, turns: { type: 'number', description: 'Turns to go back (default 1)' }, max_chars: { type: 'number', description: 'Default 3000' } } },
      run: ({ id: target, turns, max_chars }) => {
        const s = session(target)
        const read = { turns: Number(turns) || 1, maxChars: Math.min(Number(max_chars) || 3000, 20000) }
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
      description: "Stop the turn one of your children (or their children) is in, like Esc in Claude Code, and optionally send it a message. Very rare: only to prevent damage, such as two sessions that change the same files.",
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
        s.stop()
        ctx.changed()
        return `Archived "${s.meta.title}". A message from its parent takes it out of the archive again, if the user says yes.`
      },
    },
  ]
}

// The agent CLIs a session can start children on: the ones found here that Codinger can run.
const runnable = () => knownProviders().filter((p) => p.installed && p.runs)
const agentIds = () => [...new Set(['claude', ...runnable().map((p) => p.id)])]
const agentList = () => runnable().map((p) => `${p.id} (${PROVIDER_NAMES[p.id].name} through ${PROVIDER_NAMES[p.id].cli}${p.login === false ? ', not signed in' : ''})`).join(', ') || 'claude'
const agentModels = () => runnable().filter((p) => p.id !== 'claude' && p.models.length)
  .map((p) => ` ${p.id}: ${p.models.map((x) => x.id).join(', ')}${p.defaultModel ? ` (default ${p.defaultModel})` : ''}.`).join('')
