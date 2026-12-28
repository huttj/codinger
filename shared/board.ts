// The board of a session: a tab beside the chat that shows the user only what they must attend to
// now (docs/board-design.md). The agent keeps it with the board tool (server/board.ts), in small
// operations (applyOps); the user answers on it, and the answers go with the next message as one
// "Board replies" part (formatBoardReplies). Children write their own row of In work on their
// parent's board too.

import type { ImageRef } from './types.ts'
import { stripIcons } from './lucidetext.ts'

// The path of comments and reactions on a board (web/src/components/Board.tsx through FileNotes.tsx):
// their code is the item's id, their quote the passage.
export const BOARD_PATH = 'codinger:board'

// The colours of a card's icon and badge, by name.
export const BOARD_COLORS = ['green', 'blue', 'purple', 'amber', 'red', 'gray'] as const
export type BoardColor = typeof BOARD_COLORS[number]

export type BoardKind = 'decide' | 'do' | 'info' | 'todo'
export const BOARD_KINDS: BoardKind[] = ['decide', 'do', 'info', 'todo']
// Tags with an icon of their own; the agent can give another short word.
export const BOARD_TAGS = ['code', 'deployment', 'product', 'legal', 'housekeeping', 'testing'] as const

// The user's last reply to an item, as it went: seq is the user message that carried it.
export type BoardReply = { choices?: string[]; text?: string; images?: number; seq: number; t: number }

// A step of an item's checklist. who: 'user', 'agent', or the name of another person. done: when it was
// ticked, by the user on the card or by the agent.
export type CheckStep = { id: string; text: string; who?: string; done?: number }
// How far the work of an item is: a short line, and a bar when it has numbers (at of of). t: when it was set.
export type BoardProgress = { text?: string; at?: number; of?: number; t: number }
// What every kind of card can show: an item, a live entry, a row of In work, a filed item.
export type CardLook = {
  icon?: string            // a Lucide icon's name; on an item, in place of the kind's icon
  badge?: string           // its state in a word or two ("Done"), as a pill
  color?: BoardColor       // the colour of its icon, badge and bar
  details?: string         // markdown that shows when the user opens it
  progress?: BoardProgress
  files?: BoardFile[]      // documents and other files it is about, or its output
}
export type BoardFile = { path: string; name?: string }

export type BoardItem = CardLook & {
  id: string
  kind: BoardKind
  title: string
  body?: string            // markdown
  options?: string[]
  input?: boolean          // a box of its own for a value or an image
  later?: string           // decide: not due yet, and when it becomes due
  who?: 'user' | 'agent'   // todo: who does it
  blocks?: string          // what it holds back
  urgent?: boolean         // the user must deal with it now: the only red card
  important?: boolean      // it matters more than the rest, but is not urgent: a glowing yellow border
  auto?: 'permission' | 'critical'   // Codinger put it there (server/board.ts syncAuto), and takes it off
  tag?: string
  steps?: CheckStep[]
  section?: string         // the agent's own section it goes in (Board.sections); else its kind and later say where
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
export type LiveEntry = CardLook & { id: string; label: string; value: string; url?: string; note?: string; lines?: LiveLine[]; session?: string; section?: string }
// A step of a session's queue; done: when the session crossed it off.
export type WorkStep = { text: string; done?: number }
export type WorkRow = CardLook & { now: string; next: WorkStep[]; t: number }
// Rows written before steps had a state were lists of text.
export const stepsOf = (r: { next?: unknown }): WorkStep[] => Array.isArray(r.next) ? r.next.map((x) => typeof x === 'string' ? { text: x } : x as WorkStep) : []
// source: where the user's reply is: "<seq>" of a message of this session (set by Codinger), or
// what the agent gave ("session:<id>", a key such as "206.0:r1").
// section: where it was on the board when it was filed (none: filed before the board kept it).
export type FiledItem = Omit<CardLook, 'progress'> & { id: string; kind?: BoardKind; title: string; result: string; quote?: string; source?: string; t: number; tag?: string; section?: string; body?: string }

// A section of the board, in the agent's order. Codinger's own four keep their ids, and the agent can
// give them another name; any other id is a section of the agent's, which items and live entries
// name in their section. icon: a Lucide icon's name.
export const OWN_SECTIONS = { needs: 'Needs you', later: 'Later', live: 'You can test now', work: 'In work' } as const
export type BoardSection = { id: string; name: string; icon?: string }
const isOwn = (id: string): id is keyof typeof OWN_SECTIONS => Object.hasOwn(OWN_SECTIONS, id)

export type Board = {
  title?: string
  sections?: BoardSection[]   // none: Codinger's four
  updated: number
  items: BoardItem[]
  live: LiveEntry[]
  work: Record<string, WorkRow>   // by session id: this session's own row, and its children's
  filed: FiledItem[]
}

export const emptyBoard = (): Board => ({ updated: 0, items: [], live: [], work: {}, filed: [] })
// Every section, in order. Codinger's own that the agent left out still show when they have content:
// Needs you first, the others at the end.
export function sectionsOf(b: Board): BoardSection[] {
  const own = (Object.keys(OWN_SECTIONS) as (keyof typeof OWN_SECTIONS)[]).map((id) => ({ id, name: OWN_SECTIONS[id] }))
  const set = b.sections ?? []
  if (!set.length) return own
  const left = own.filter((o) => !set.some((s) => s.id === o.id))
  return [...left.filter((o) => o.id === 'needs'), ...set, ...left.filter((o) => o.id !== 'needs')]
}
// Where an item or a live entry shows. A section that is not on the board does not hide it.
const custom = (b: Board, id?: string) => !!id && !isOwn(id) && !!b.sections?.some((s) => s.id === id)
export const sectionOfItem = (b: Board, i: BoardItem) => custom(b, i.section) ? i.section! : i.later || i.kind === 'todo' ? 'later' : 'needs'
export const sectionOfFiled = (b: Board, f: FiledItem) => f.section && sectionsOf(b).some((s) => s.id === f.section) ? f.section : f.kind === 'todo' ? 'later' : 'needs'
export const sectionOfLive = (b: Board, e: LiveEntry) => custom(b, e.section) ? e.section! : 'live'

export const boardUsed = (b: Board | null | undefined) => !!b && (b.items.length + b.live.length + Object.keys(b.work).length + b.filed.length > 0 || !!b.title)

// An item the agent must still handle: the user's last word on it has no answer (op reply) yet, or
// the user hid it. Filing or removing it handles it too.
export const unhandled = (i: BoardItem) => !!i.hidden || i.thread?.at(-1)?.from === 'user'
// The user answered the item (a choice, a text, Done or You decide), and the agent did nothing with it yet.
// A comment or a reaction on a passage of it is no answer to the item.
export const answered = (i: BoardItem) => !!i.reply && i.thread?.at(-1)?.from === 'user' && !i.thread.some((m) => m.from === 'agent' && m.t >= i.reply!.t)
export const openFor = (i: BoardItem) => !i.hidden && !i.later && i.kind !== 'todo'
// It holds back work now: red, first, on the tab's badge, and a push to the user's phone.
// A to-do that holds something back is not for now, unless it is urgent too.
export const blocking = (i: BoardItem) => !i.hidden && !i.later && (!!i.urgent || (!!i.blocks && i.kind !== 'todo'))

// ---- operations ---------------------------------------------------------------------

type ProgressIn = string | { text?: string; at?: number; of?: number }
type LookIn = { icon?: string | null; badge?: string | null; color?: BoardColor | null; details?: string | null; progress?: ProgressIn | null; files?: (string | BoardFile)[] | null }
type StepIn = string | { text: string; who?: string; done?: boolean }
export type BoardOp =
  | { op: 'add'; id: string; kind: BoardKind; title: string; body?: string; details?: string; progress?: ProgressIn; options?: string[]; input?: boolean; later?: string; who?: 'user' | 'agent'; blocks?: string; urgent?: boolean; important?: boolean; tag?: string; icon?: string; badge?: string; color?: BoardColor; section?: string; steps?: StepIn[]; files?: (string | BoardFile)[]; sessions?: string[] }
  | { op: 'update'; id: string; kind?: BoardKind; title?: string; body?: string; details?: string | null; progress?: ProgressIn | null; options?: string[]; input?: boolean; later?: string | null; who?: 'user' | 'agent'; blocks?: string | null; urgent?: boolean; important?: boolean; tag?: string | null; icon?: string | null; badge?: string | null; color?: BoardColor | null; section?: string | null; steps?: StepIn[]; files?: (string | BoardFile)[]; sessions?: string[] }
  | { op: 'check'; id: string; step: number | string; done?: boolean }
  | { op: 'progress'; id?: string; text?: string; at?: number; of?: number }
  | { op: 'due'; id: string }
  | { op: 'reply'; id: string; text: string }
  | { op: 'file'; id: string; result: string; quote?: string; source?: string } & LookIn
  | { op: 'remove'; id: string }
  | { op: 'live'; id: string; label: string; value: string; url?: string; note?: string; lines?: LiveLine[]; session?: string; section?: string } & LookIn
  | { op: 'unlive'; id: string }
  | { op: 'work'; now?: string; next?: (string | { text: string; done?: boolean })[] } & LookIn
  | { op: 'step'; text: string }
  | { op: 'done'; step: number | string }
  | { op: 'unstep'; step: number | string }
  | { op: 'clear_done' }
  | { op: 'unwork'; session: string }
  | { op: 'title'; text: string }
  | { op: 'sections'; list: { id: string; name?: string; icon?: string }[] }

const MAX_SECTIONS = 12, MAX_ITEMS = 60, MAX_FILED = 400, MAX_THREAD = 40
// The agent changed an item after the user's reply on it: that answers the reply (unhandled).
const answer = (it: BoardItem, now: number) => { if (it.thread?.at(-1)?.from === 'user') it.thread = [...it.thread, { from: 'agent' as const, text: '(changed the item)', t: now }].slice(-MAX_THREAD) }
const str = (v: unknown, max: number): string => typeof v === 'string' ? v.slice(0, max) : ''
// A short text: an icon in it (shared/lucidetext.ts) does not count, and is not cut.
const short = (v: unknown, max: number): string => { const s = str(v, max + 200); return stripIcons(s).length <= max ? s : stripIcons(s).slice(0, max) }
const list = (v: unknown, max: number, len = 300): string[] => Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x: string) => x.slice(0, len)) : []
const idOf = (v: unknown) => { const s = str(v, 60).trim(); if (!/^[\w.-]+$/.test(s)) throw new Error(`Give each item an id of letters, digits, "-", "_" or "." (got "${s}")`); return s }

// Progress as the agent gives it: a text, numbers, or both; with neither, there is none.
function progressIn(v: any, now: number): BoardProgress | undefined {
  const text = short(typeof v === 'string' ? v : v?.text, 200).trim()
  const of = Number.isFinite(v?.of) && v.of > 0 ? v.of as number : undefined
  const at = of && Number.isFinite(v?.at) ? Math.min(of, Math.max(0, v.at as number)) : undefined
  return text || at != null ? { ...(text ? { text } : {}), ...(at != null ? { at, of } : {}), t: now } : undefined
}

// The look of a card (CardLook): null or an empty text takes one off; what is not given stays.
function setLook(it: CardLook, o: any, now: number) {
  if (typeof o.icon === 'string' || o.icon === null) { const v = str(o.icon, 60).trim(); if (v) it.icon = v; else delete it.icon }
  if (typeof o.badge === 'string' || o.badge === null) { const v = short(o.badge, 24).trim(); if (v) it.badge = v; else delete it.badge }
  if (BOARD_COLORS.includes(o.color)) it.color = o.color; else if (o.color === null || o.color === '') delete it.color
  if (typeof o.details === 'string' || o.details === null) { if (o.details) it.details = str(o.details, 12000); else delete it.details }
  if (o.progress !== undefined) { const pr = progressIn(o.progress, now); if (pr) it.progress = pr; else delete it.progress }
  if (Array.isArray(o.files) || o.files === null) { const files = filesIn(o.files); if (files.length) it.files = files; else delete it.files }
}

// A checklist as the agent gives it, whole. A step with the same text as before keeps its id and its
// tick, so a new list does not undo what the user ticked.
function stepsIn(v: unknown, was: CheckStep[] = [], now: number): CheckStep[] {
  let n = Math.max(0, ...was.map((s) => Number(s.id) || 0))
  const left = [...was]
  return (Array.isArray(v) ? v : []).slice(0, 30).flatMap((x: any): CheckStep[] => {
    const text = str(typeof x === 'string' ? x : x?.text, 300).trim()
    if (!text) return []
    const at = left.findIndex((s) => s.text === text)
    const old = at >= 0 ? left.splice(at, 1)[0] : undefined
    const who = typeof x?.who === 'string' ? str(x.who, 40).trim() : old?.who
    const done = typeof x?.done === 'boolean' ? (x.done ? old?.done ?? now : undefined) : old?.done
    return [{ id: old?.id ?? String(++n), text, ...(who ? { who } : {}), ...(done ? { done } : {}) }]
  })
}
const filesIn = (v: unknown): BoardFile[] => (Array.isArray(v) ? v : []).slice(0, 12).flatMap((x: any): BoardFile[] => {
  const path = str(typeof x === 'string' ? x : x?.path, 600).trim(), name = str(x?.name, 120).trim()
  return path ? [{ path, ...(name ? { name } : {}) }] : []
})
// A step by its number, from 1, or by the start of its text.
function stepBy<T extends { text: string }>(steps: T[], k: unknown): T | undefined {
  if (typeof k === 'number') return steps[k - 1]
  const q = String(k ?? '').trim().toLowerCase()
  return q ? steps.find((s) => s.text.toLowerCase() === q) ?? steps.find((s) => s.text.toLowerCase().startsWith(q)) : undefined
}

// Crossed-off steps stay in view; only the last 8 of them.
function lastDone(steps: WorkStep[]): WorkStep[] {
  const done = steps.filter((x) => x.done), drop = new Set(done.slice(0, Math.max(0, done.length - 8)))
  return steps.filter((x) => !drop.has(x))
}
// The queue as the agent gives it, whole. Steps crossed off before stay, first, and a step with the same text
// stays crossed off. An open step that is not in the new list goes, and the agent hears of it.
function queueIn(v: unknown[], was: WorkStep[], now: number, notes: string[]): WorkStep[] {
  const next = v.slice(0, 30).flatMap((x: any): WorkStep[] => {
    const text = str(typeof x === 'string' ? x : x?.text, 400).trim()
    if (!text) return []
    const old = was.find((s) => s.text === text)
    const done = typeof x?.done === 'boolean' ? (x.done ? old?.done ?? now : undefined) : old?.done
    return [{ text, ...(done ? { done } : {}) }]
  })
  const left = was.filter((s) => !next.some((n) => n.text === s.text))
  const gone = left.filter((s) => !s.done)
  if (gone.length) notes.push(`work: these open steps are off your queue: ${gone.map((s) => `"${s.text.slice(0, 60)}"`).join(', ')}. If one is done, add it to next with done: true, so that the user sees it crossed off`)
  return lastDone([...left.filter((s) => s.done), ...next])
}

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
        if (o.tag) it.tag = short(o.tag, 30).toLowerCase()
        setLook(it, o, now)
        if (o.section) it.section = str(o.section, 60)
        const steps = stepsIn(o.steps, was?.steps, now); if (steps.length) it.steps = steps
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
        if (o.tag === null || o.tag === '') delete it.tag; else if (typeof o.tag === 'string') it.tag = short(o.tag, 30).toLowerCase()
        setLook(it, o, now)
        if (o.section === null || o.section === '') delete it.section; else if (typeof o.section === 'string') it.section = str(o.section, 60)
        if (Array.isArray(o.steps)) { const steps = stepsIn(o.steps, it.steps, now); if (steps.length) it.steps = steps; else delete it.steps }
        if (Array.isArray(o.sessions)) { const ss = list(o.sessions, 12, 80); if (ss.length) it.sessions = ss; else delete it.sessions }
        // A changed item asks for a new look: an acknowledgment and a hide were for the old one.
        // A change answers the user's last reply on it.
        delete it.ack; delete it.hidden
        answer(it, now)
        it.changed = now
        break
      }
      // How far it is: an item or a live entry; with no id, the caller's own row of In work. The item does not become new for it, and an acknowledgment or a hide stays.
      case 'progress': {
        const it: CardLook | undefined = o.id ? find(str(o.id, 60)) ?? b.live.find((x) => x.id === o.id) : b.work[sid] ??= { now: '', next: [], t: now }
        if (!it) { notes.push(`progress: no item or live entry "${o.id}"`); break }
        const pr = progressIn(o, now); if (pr) it.progress = pr; else delete it.progress
        break
      }
      // Ticks a step of an item's checklist, or with done: false takes the tick off.
      case 'check': {
        const it = find(str(o.id, 60)), s = it && stepBy(it.steps ?? [], o.step)
        if (!it || !s) { notes.push(`check: no ${it ? `step "${o.step}" on "${o.id}"` : `item "${o.id}"`}`); break }
        if (o.done === false) delete s.done; else s.done ??= now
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
        if (!it) {
          // Filed already: changes what is given on the newest one with that id.
          const f = b.filed.find((x) => x.id === id)
          if (!f) { notes.push(`file: no item "${id}"`); break }
          if (o.result) f.result = str(o.result, 1000)
          setLook(f, { ...o, progress: undefined }, now)
          break
        }
        const r = it.reply
        const lastUser = it.thread?.findLast((m) => m.from === 'user')
        const quote = str(o.quote, 600) || (r ? [r.choices?.join('; '), r.text].filter(Boolean).join(' · ') : '') || (it.ack ? 'Acknowledged' : it.hidden ? 'Hidden' : lastUser?.text ?? '')
        const seq = r?.seq ?? lastUser?.seq
        const source = str(o.source, 120) || (seq != null ? String(seq) : '')
        const look: CardLook = { ...(it.icon ? { icon: it.icon } : {}), ...(it.badge ? { badge: it.badge } : {}), ...(it.color ? { color: it.color } : {}), ...(it.details ? { details: it.details } : {}), ...(it.files ? { files: it.files } : {}) }
        setLook(look, { ...o, progress: undefined }, now)
        b.filed.unshift({ ...look, ...(it.body ? { body: it.body } : {}), id, kind: it.kind, title: it.title, result: str(o.result, 1000), ...(quote ? { quote: quote.slice(0, 600) } : {}), ...(source ? { source } : {}), ...(it.tag ? { tag: it.tag } : {}), section: sectionOfItem(b, it), t: now })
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
        if (o.section) e.section = str(o.section, 60)
        setLook(e, o, now)
        const at = b.live.findIndex((x) => x.id === id)
        if (at >= 0) b.live[at] = e; else b.live.push(e)
        break
      }
      case 'unlive': b.live = b.live.filter((x) => x.id !== o.id); break
      // The queue: work sets the row (now, and the steps when given); step adds one; done crosses one
      // off (its number among the open steps, from 1, or the start of its text); clear_done drops them.
      case 'work': {
        const was = b.work[sid]
        b.work[sid] = { ...was, now: typeof o.now === 'string' ? str(o.now, 600) : was?.now ?? '', next: Array.isArray(o.next) ? queueIn(o.next, was ? stepsOf(was) : [], now, notes) : was ? stepsOf(was) : [], t: now }
        setLook(b.work[sid], o, now)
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
        b.work[sid] = { ...r, next: lastDone(steps), t: now }
        break
      }
      // Takes a step off without crossing it off: its number among the open steps, or the start of the text of any step.
      case 'unstep': {
        const r = b.work[sid], steps = r ? stepsOf(r) : []
        const hit = stepBy(typeof o.step === 'number' ? steps.filter((x) => !x.done) : steps, o.step)
        if (!r || !hit) { notes.push(`unstep: no step "${o.step}" in your queue`); break }
        b.work[sid] = { ...r, next: steps.filter((x) => x !== hit), t: now }
        break
      }
      case 'clear_done': { const r = b.work[sid]; if (r) b.work[sid] = { ...r, next: stepsOf(r).filter((x) => !x.done), t: now }; break }
      case 'unwork': delete b.work[str(o.session, 80) || sid]; break
      case 'title': if (o.text) b.title = str(o.text, 200); else delete b.title; break
      // The whole list, in order; an empty one gives Codinger's four again.
      case 'sections': {
        if (!Array.isArray(o.list)) throw new Error('sections: give list, all the sections in order (an empty list gives the usual four)')
        if (o.list.length > MAX_SECTIONS) throw new Error(`sections: at most ${MAX_SECTIONS}`)
        const next: BoardSection[] = []
        for (const s of o.list) {
          const id = idOf(s?.id)
          if (next.some((x) => x.id === id)) throw new Error(`sections: "${id}" is there twice`)
          const name = short(s.name, 60).trim() || b.sections?.find((x) => x.id === id)?.name || (isOwn(id) ? OWN_SECTIONS[id] : '')
          if (!name) throw new Error(`sections: give "${id}" a name`)
          const icon = str(s.icon, 60) || b.sections?.find((x) => x.id === id)?.icon
          next.push({ id, name, ...(icon ? { icon } : {}) })
        }
        if (next.length) b.sections = next; else delete b.sections
        break
      }
      default: notes.push(`unknown op "${o.op}"`)
    }
  }
  // Checked at the end, so that an item can come before its section in the same call.
  for (const x of [...b.items, ...b.live]) if (x.section && !custom(b, x.section)) {
    notes.push(isOwn(x.section) ? `${x.id}: "${x.section}" is one of Codinger's sections, which take items by kind and later; section ignored` : `${x.id}: no section "${x.section}" on the board (op sections); section ignored`)
    delete x.section
  }
  b.updated = now
  return notes
}

// ---- the user's replies -------------------------------------------------------------

// A step the user ticked (done), or took the tick off.
export type Tick = { id: string; text: string; done: boolean }
// One reply on one item, as the page sends it. act: reply (a choice, text, images, or a comment),
// ack (an info item read), done (an action the user did), hide (does not apply), tick (steps of
// its checklist), ask (the user asks the agent to keep a board; no item).
export type BoardReplyPart = { id: string; title: string; act: 'reply' | 'ack' | 'done' | 'delegate' | 'hide' | 'ask' | 'tick'; choices?: string[]; text?: string; images?: number; ticks?: Tick[] }

export function formatBoardReplies(items: BoardReplyPart[]): string {
  const asks = items.filter((i) => i.act === 'ask')
  const rest = items.filter((i) => i.act !== 'ask')
  const out: string[] = []
  if (asks.length) out.push('**The user asks you to keep a board for this session.** Start it now with the board tool, and keep it up to date from now on.')
  if (rest.length) {
    out.push('**Board replies:**')
    for (const i of rest) {
      const head = `- \`${i.id}\` ("${i.title.slice(0, 120)}")`
      if (i.act === 'tick') {
        const names = (done: boolean) => (i.ticks ?? []).filter((t) => t.done === done).map((t) => `"${t.text}"`).join(', ')
        out.push(`${head}: ${[names(true) && `ticked ${names(true)}`, names(false) && `took the tick off ${names(false)}`].filter(Boolean).join('; ')} (the board has it already)`)
      }
      else if (i.act === 'ack') out.push(`${head}: acknowledged`)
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
