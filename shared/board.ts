// The board of a session: a tab beside the chat that shows the user only what they must attend to
// now (docs/board-design.md). The agent keeps it with the board tool (server/board.ts), in small
// operations (applyOps); the user answers on it, and the answers go with the next message as one
// "Board replies" part (formatBoardReplies). Children write their own row of In work on their
// parent's board too.

import type { ImageRef } from './types.ts'

// The path of comments and reactions on a board (web/src/components/Board.tsx through FileNotes.tsx):
// their code is the item's id, their quote the passage.
export const BOARD_PATH = 'codinger:board'

export type BoardKind = 'decide' | 'do' | 'info' | 'todo'
export const BOARD_KINDS: BoardKind[] = ['decide', 'do', 'info', 'todo']
// Tags with an icon of their own; the agent can give another short word.
export const BOARD_TAGS = ['code', 'deployment', 'product', 'legal', 'housekeeping', 'testing'] as const

// The user's last reply to an item, as it went: seq is the user message that carried it.
export type BoardReply = { choices?: string[]; text?: string; images?: number; seq: number; t: number }

export type BoardItem = {
  id: string
  kind: BoardKind
  title: string
  body?: string
  options?: string[]
  input?: boolean          // a box of its own for a value or an image
  later?: string           // decide: not due yet, and when it becomes due
  who?: 'user' | 'agent'   // todo: who does it
  blocks?: string          // what it holds back
  urgent?: boolean         // the user must deal with it now: the only red card
  important?: boolean      // it matters more than the rest, but is not urgent: a glowing yellow border
  auto?: 'permission' | 'critical'   // Codinger put it there (server/board.ts syncAuto), and takes it off
  tag?: string
  sessions?: string[]      // ids of the sessions that work on it
  since: number
  changed: number
  thread?: { from: 'user' | 'agent'; text: string; t: number; seq?: number }[]
  // The user's state of the item, from the messages that went (server/board.ts recordReplies).
  ack?: number
  hidden?: number
  reply?: BoardReply
}
// lines: short lines the user can react to or comment on one by one ("New since your last look").
// url: a web address, or a chrome:// page that Codinger opens in Chrome (server/index.ts open-url).
// session: the session it comes from (its critter shows beside it).
// A line can have details, which show when the user points at it: a note (where to find it, what to
// expect), a link, and a screenshot (image: a path on this machine, which Codinger copies into its
// images, or an /api/images/ address).
export type LiveLine = string | { text: string; note?: string; url?: string; image?: string }
export const lineText = (l: LiveLine) => typeof l === 'string' ? l : l.text
export type LiveEntry = { id: string; label: string; value: string; url?: string; note?: string; lines?: LiveLine[]; session?: string }
// A step of a session's queue; done: when the session crossed it off.
export type WorkStep = { text: string; done?: number }
export type WorkRow = { now: string; next: WorkStep[]; t: number }
// Rows written before steps had a state were lists of text.
export const stepsOf = (r: { next?: unknown }): WorkStep[] => Array.isArray(r.next) ? r.next.map((x) => typeof x === 'string' ? { text: x } : x as WorkStep) : []
// source: where the user's reply is: "<seq>" of a message of this session (set by Codinger), or
// what the agent gave ("session:<id>", a key such as "206.0:r1").
export type FiledItem = { id: string; kind?: BoardKind; title: string; result: string; quote?: string; source?: string; t: number; tag?: string }

export type Board = {
  title?: string
  updated: number
  items: BoardItem[]
  live: LiveEntry[]
  work: Record<string, WorkRow>   // by session id: this session's own row, and its children's
  filed: FiledItem[]
}

export const emptyBoard = (): Board => ({ updated: 0, items: [], live: [], work: {}, filed: [] })
export const boardUsed = (b: Board | null | undefined) => !!b && (b.items.length + b.live.length + Object.keys(b.work).length + b.filed.length > 0 || !!b.title)

// An item the agent must still handle: the user's last word on it has no answer (op reply) yet, or
// the user hid it. Filing or removing it handles it too.
export const unhandled = (i: BoardItem) => !!i.hidden || i.thread?.at(-1)?.from === 'user'
export const openFor = (i: BoardItem) => !i.hidden && !i.later && i.kind !== 'todo'
// It holds back work now: red, first, on the tab's badge, and a push to the user's phone.
// A to-do that holds something back is not for now, unless it is urgent too.
export const blocking = (i: BoardItem) => !i.hidden && !i.later && (!!i.urgent || (!!i.blocks && i.kind !== 'todo'))

// ---- operations ---------------------------------------------------------------------

export type BoardOp =
  | { op: 'add'; id: string; kind: BoardKind; title: string; body?: string; options?: string[]; input?: boolean; later?: string; who?: 'user' | 'agent'; blocks?: string; urgent?: boolean; important?: boolean; tag?: string; sessions?: string[] }
  | { op: 'update'; id: string; kind?: BoardKind; title?: string; body?: string; options?: string[]; input?: boolean; later?: string | null; who?: 'user' | 'agent'; blocks?: string | null; urgent?: boolean; important?: boolean; tag?: string | null; sessions?: string[] }
  | { op: 'due'; id: string }
  | { op: 'reply'; id: string; text: string }
  | { op: 'file'; id: string; result: string; quote?: string; source?: string }
  | { op: 'remove'; id: string }
  | { op: 'live'; id: string; label: string; value: string; url?: string; note?: string; lines?: LiveLine[]; session?: string }
  | { op: 'unlive'; id: string }
  | { op: 'work'; now?: string; next?: string[] }
  | { op: 'step'; text: string }
  | { op: 'done'; step: number | string }
  | { op: 'clear_done' }
  | { op: 'unwork'; session: string }
  | { op: 'title'; text: string }

const MAX_ITEMS = 60, MAX_FILED = 400, MAX_THREAD = 40
// The agent changed an item after the user's reply on it: that answers the reply (unhandled).
const answer = (it: BoardItem, now: number) => { if (it.thread?.at(-1)?.from === 'user') it.thread = [...it.thread, { from: 'agent' as const, text: '(changed the item)', t: now }].slice(-MAX_THREAD) }
const str = (v: unknown, max: number): string => typeof v === 'string' ? v.slice(0, max) : ''
const list = (v: unknown, max: number, len = 300): string[] => Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x: string) => x.slice(0, len)) : []
const idOf = (v: unknown) => { const s = str(v, 60).trim(); if (!/^[\w.-]+$/.test(s)) throw new Error(`Give each item an id of letters, digits, "-", "_" or "." (got "${s}")`); return s }

// Applies the agent's operations in order; sid: the session that calls (its row of In work).
// Returns a line for each operation that did nothing, for the tool's answer.
export function applyOps(b: Board, ops: BoardOp[], sid: string, now = Date.now()): string[] {
  const notes: string[] = []
  const find = (id: string) => b.items.find((i) => i.id === id)
  for (const raw of ops) {
    const o = raw as any
    switch (o.op) {
      case 'add': {
        const id = idOf(o.id)
        const kind: BoardKind = BOARD_KINDS.includes(o.kind) ? o.kind : 'info'
        const title = str(o.title, 300).trim()
        if (!title) throw new Error(`add ${id}: give a title`)
        const was = find(id)
        const it: BoardItem = { id, kind, title, since: was?.since ?? now, changed: now, ...(was?.thread ? { thread: was.thread } : {}) }
        if (o.body) it.body = str(o.body, 4000)
        const opts = list(o.options, 12); if (opts.length) it.options = opts
        if (o.input) it.input = true
        if (o.later) it.later = str(o.later, 300)
        if (o.who === 'user' || o.who === 'agent') it.who = o.who
        if (o.blocks) it.blocks = str(o.blocks, 300)
        if (o.urgent) it.urgent = true
        if (o.important) it.important = true
        if (o.tag) it.tag = str(o.tag, 30).toLowerCase()
        const ss = list(o.sessions, 12, 80); if (ss.length) it.sessions = ss
        if (was) b.items[b.items.indexOf(was)] = it
        else { if (b.items.length >= MAX_ITEMS) throw new Error(`The board has ${MAX_ITEMS} items: file or remove some first`); b.items.push(it) }
        break
      }
      case 'update': {
        const it = find(str(o.id, 60))
        if (!it) { notes.push(`update: no item "${o.id}"`); break }
        if (o.kind && BOARD_KINDS.includes(o.kind)) it.kind = o.kind
        if (typeof o.title === 'string' && o.title.trim()) it.title = str(o.title, 300).trim()
        if (typeof o.body === 'string') { if (o.body) it.body = str(o.body, 4000); else delete it.body }
        if (Array.isArray(o.options)) { const opts = list(o.options, 12); if (opts.length) it.options = opts; else delete it.options }
        if (typeof o.input === 'boolean') { if (o.input) it.input = true; else delete it.input }
        if (o.later === null || o.later === '') delete it.later; else if (typeof o.later === 'string') it.later = str(o.later, 300)
        if (o.who === 'user' || o.who === 'agent') it.who = o.who
        if (o.blocks === null || o.blocks === '') delete it.blocks; else if (typeof o.blocks === 'string') it.blocks = str(o.blocks, 300)
        if (typeof o.urgent === 'boolean') { if (o.urgent) it.urgent = true; else delete it.urgent }
        if (typeof o.important === 'boolean') { if (o.important) it.important = true; else delete it.important }
        if (o.tag === null || o.tag === '') delete it.tag; else if (typeof o.tag === 'string') it.tag = str(o.tag, 30).toLowerCase()
        if (Array.isArray(o.sessions)) { const ss = list(o.sessions, 12, 80); if (ss.length) it.sessions = ss; else delete it.sessions }
        // A changed item asks for a new look: an acknowledgment and a hide were for the old one.
        // A change answers the user's last reply on it.
        delete it.ack; delete it.hidden
        answer(it, now)
        it.changed = now
        break
      }
      case 'due': {
        const it = find(str(o.id, 60))
        if (!it) { notes.push(`due: no item "${o.id}"`); break }
        delete it.later
        if (it.kind === 'todo') it.kind = 'do'
        answer(it, now)
        it.changed = now
        break
      }
      case 'reply': {
        const it = find(str(o.id, 60))
        if (!it) { notes.push(`reply: no item "${o.id}"`); break }
        const text = str(o.text, 4000).trim()
        if (!text) break
        it.thread = [...(it.thread ?? []), { from: 'agent' as const, text, t: now }].slice(-MAX_THREAD)
        it.changed = now
        break
      }
      case 'file': {
        const id = str(o.id, 60)
        const it = find(id)
        if (!it) { notes.push(`file: no item "${id}"`); break }
        const r = it.reply
        const lastUser = it.thread?.findLast((m) => m.from === 'user')
        const quote = str(o.quote, 600) || (r ? [r.choices?.join('; '), r.text].filter(Boolean).join(' · ') : '') || (it.ack ? 'Acknowledged' : it.hidden ? 'Hidden' : lastUser?.text ?? '')
        const seq = r?.seq ?? lastUser?.seq
        const source = str(o.source, 120) || (seq != null ? String(seq) : '')
        b.filed.unshift({ id, kind: it.kind, title: it.title, result: str(o.result, 1000), ...(quote ? { quote: quote.slice(0, 600) } : {}), ...(source ? { source } : {}), ...(it.tag ? { tag: it.tag } : {}), t: now })
        b.filed = b.filed.slice(0, MAX_FILED)
        b.items = b.items.filter((x) => x !== it)
        break
      }
      case 'remove': {
        const n = b.items.length
        b.items = b.items.filter((x) => x.id !== o.id)
        if (n === b.items.length) notes.push(`remove: no item "${o.id}"`)
        break
      }
      case 'live': {
        const id = idOf(o.id)
        const e: LiveEntry = { id, label: str(o.label, 120) || id, value: str(o.value, 600) }
        if (o.url && /^(https?|chrome):\/\//.test(o.url)) e.url = str(o.url, 600)
        if (o.note) e.note = str(o.note, 1000)
        const lines: LiveLine[] = (Array.isArray(o.lines) ? o.lines : []).slice(0, 30).flatMap((l: any): LiveLine[] => {
          if (typeof l === 'string') return l.trim() ? [l.slice(0, 400)] : []
          if (!l || typeof l.text !== 'string' || !l.text.trim()) return []
          const d: { text: string; note?: string; url?: string; image?: string } = { text: str(l.text, 400) }
          if (l.note) d.note = str(l.note, 1000)
          if (l.url && /^(https?|chrome):\/\//.test(l.url)) d.url = str(l.url, 600)
          if (l.image) d.image = str(l.image, 600)
          return [d.note || d.url || d.image ? d : d.text]
        })
        if (lines.length) e.lines = lines
        if (o.session) e.session = str(o.session, 80)
        const at = b.live.findIndex((x) => x.id === id)
        if (at >= 0) b.live[at] = e; else b.live.push(e)
        break
      }
      case 'unlive': b.live = b.live.filter((x) => x.id !== o.id); break
      // The queue: work sets the row (now, and the steps when given); step adds one; done crosses one
      // off (its number among the open steps, from 1, or the start of its text); clear_done drops them.
      case 'work': {
        const was = b.work[sid]
        b.work[sid] = { now: typeof o.now === 'string' ? str(o.now, 600) : was?.now ?? '', next: Array.isArray(o.next) ? list(o.next, 30, 400).map((text) => ({ text })) : was ? stepsOf(was) : [], t: now }
        break
      }
      case 'step': {
        const text = str(o.text, 400).trim()
        if (!text) break
        const r = b.work[sid] ?? { now: '', next: [], t: now }
        b.work[sid] = { ...r, next: [...stepsOf(r), { text }].slice(-40), t: now }
        break
      }
      case 'done': {
        const r = b.work[sid]
        const steps = r ? stepsOf(r) : []
        const open = steps.filter((x) => !x.done)
        const hit = typeof o.step === 'number' ? open[o.step - 1]
          : open.find((x) => x.text === String(o.step)) ?? open.find((x) => x.text.toLowerCase().startsWith(String(o.step ?? '').toLowerCase().trim()) && String(o.step ?? '').trim())
        if (!r || !hit) { notes.push(`done: no open step "${o.step}" in your queue`); break }
        hit.done = now
        // Crossed-off steps stay in view; only the last 8 of them.
        const done = steps.filter((x) => x.done)
        const drop = new Set(done.slice(0, Math.max(0, done.length - 8)))
        b.work[sid] = { ...r, next: steps.filter((x) => !drop.has(x)), t: now }
        break
      }
      case 'clear_done': { const r = b.work[sid]; if (r) b.work[sid] = { ...r, next: stepsOf(r).filter((x) => !x.done), t: now }; break }
      case 'unwork': delete b.work[str(o.session, 80) || sid]; break
      case 'title': if (o.text) b.title = str(o.text, 200); else delete b.title; break
      default: notes.push(`unknown op "${o.op}"`)
    }
  }
  b.updated = now
  return notes
}

// ---- the user's replies -------------------------------------------------------------

// One reply on one item, as the page sends it. act: reply (a choice, text, images, or a comment),
// ack (an info item read), done (an action the user did), hide (does not apply), ask (the user asks the agent to keep a
// board; no item).
export type BoardReplyPart = { id: string; title: string; act: 'reply' | 'ack' | 'done' | 'delegate' | 'hide' | 'ask'; choices?: string[]; text?: string; images?: number }

export function formatBoardReplies(items: BoardReplyPart[]): string {
  const asks = items.filter((i) => i.act === 'ask')
  const rest = items.filter((i) => i.act !== 'ask')
  const out: string[] = []
  if (asks.length) out.push('**The user asks you to keep a board for this session.** Start it now with the board tool, and keep it up to date from now on.')
  if (rest.length) {
    out.push('**Board replies:**')
    for (const i of rest) {
      const head = `- \`${i.id}\` ("${i.title.slice(0, 120)}")`
      if (i.act === 'ack') out.push(`${head}: acknowledged`)
      else if (i.act === 'delegate') out.push(`${head}: the user lets you decide. Decide, say what you chose in one line, and file it`)
      else if (i.act === 'done') out.push(`${head}: the user marked it done${i.text?.trim() ? `, with: ${i.text.trim()}` : ''}${i.images ? ` [${i.images === 1 ? 'an image' : `${i.images} images`}, below]` : ''}`)
      else if (i.act === 'hide') out.push(`${head}: hidden${i.text?.trim() ? `, with a note: ${i.text.trim()}` : ''}`)
      else {
        const bits: string[] = []
        if (i.choices?.length) bits.push(`Chose: ${i.choices.join('; ')}`)
        if (i.text?.trim()) bits.push(i.text.trim())
        if (i.images) bits.push(`[${i.images === 1 ? 'an image' : `${i.images} images`}, below]`)
        const reaction = !i.choices?.length && !i.images && !!i.text?.trim() && !/[\p{L}\p{N}]/u.test(i.text)
        out.push(`${head}${i.choices?.length ? ':' : reaction ? ', reaction:' : ', comment:'} ${bits.join('. ') || '(empty)'}`)
      }
    }
  }
  return out.join('\n')
}
