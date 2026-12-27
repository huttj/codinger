// Each session's board (shared/board.ts, docs/board-design.md): one JSON file for each session in
// DATA/boards/. The agent changes it with the board tool; the user's replies on it come with the
// messages they send (recordReplies), and a turn that leaves a reply unhandled hears of it with the
// next message (unhandledNote). A child's row of In work goes on its parent's board too.

import fs from 'node:fs'
import path from 'node:path'
import { DATA, saveImage } from './store.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import type { Tool } from './mcp.ts'
import type { Part, SessionMeta } from '../shared/types.ts'
import { stripIcons } from '../shared/lucidetext.ts'
import { BOARD_COLORS, BOARD_KINDS, BOARD_PATH, applyOps, blocking, boardUsed, emptyBoard, openFor, sectionOfItem, sectionOfLive, sectionsOf, stepsOf, unhandled, type Board, type BoardItem, type BoardOp } from '../shared/board.ts'

const DIR = path.join(DATA, 'boards')
fs.mkdirSync(DIR, { recursive: true })
const fileOf = (sid: string) => path.join(DIR, `${sid.replace(/[^\w-]/g, '')}.json`)
const cache = new Map<string, Board>()

type Deps = {
  meta(sid: string): SessionMeta | undefined
  changed(sid: string, board: Board): void
  // A push to the user's phone (server/remote.ts remoteNotify).
  push?(n: { title: string; body: string; session: string }): void
}
let deps: Deps = { meta: () => undefined, changed: () => {} }
export function initBoards(d: Deps) { deps = d }

export function boardOf(sid: string): Board {
  let b = cache.get(sid)
  if (b) return b
  b = readSafe<Board>(fileOf(sid), (raw) => { const v = JSON.parse(raw); if (!v || !Array.isArray(v.items)) throw new Error('not a board'); return v }) ?? emptyBoard()
  cache.set(sid, b)
  return b
}
function save(sid: string, b: Board) {
  cache.set(sid, b)
  writeSafeQuiet(fileOf(sid), JSON.stringify(b))
  deps.changed(sid, b)
}

// The board in short form, for the tool's answer: what the user did on each item.
function summary(b: Board, sid: string): string {
  const lines: string[] = []
  const needs = b.items.filter(openFor), later = b.items.filter((i) => !openFor(i) && !i.hidden), hidden = b.items.filter((i) => i.hidden)
  lines.push(`Board${b.title ? ` "${b.title}"` : ''}: ${needs.length} in Needs you, ${later.length} in Later, ${hidden.length} hidden, ${b.live.length} in You can test now, ${Object.keys(b.work).length} rows in In work, ${b.filed.length} filed.`)
  if (b.sections) lines.push(`Sections, in order: ${sectionsOf(b).map((s) => `${s.id} "${s.name}"${s.id === 'work' ? '' : ` (${b.items.filter((i) => !i.hidden && sectionOfItem(b, i) === s.id).length + b.live.filter((e) => sectionOfLive(b, e) === s.id).length})`}`).join(', ')}.`)
  for (const i of b.items) {
    const st: string[] = []
    if (i.section) st.push(`in ${i.section}`)
    if (i.progress) st.push(`progress: ${[i.progress.text?.slice(0, 80), i.progress.of ? `${i.progress.at} of ${i.progress.of}` : ''].filter(Boolean).join(', ')}`)
    if (i.steps?.length) {
      const open = i.steps.filter((s) => !s.done)
      st.push(open.length ? `${i.steps.length - open.length} of ${i.steps.length} steps done; open: ${open.map((s) => `${i.steps!.indexOf(s) + 1}. ${s.text.slice(0, 50)}${s.who ? ` (${s.who})` : ''}`).join(', ')}` : `all ${i.steps.length} steps done`)
    }
    if (i.later) st.push(`later: ${i.later}`)
    if (i.ack) st.push('acknowledged')
    if (i.hidden) st.push('HIDDEN by the user: file or remove it')
    const last = i.thread?.at(-1)
    if (last?.from === 'user') st.push(`USER REPLIED: "${last.text.slice(0, 160)}": change the item (op update), file it, or remove it`)
    lines.push(`- ${i.kind} \`${i.id}\`: ${i.title.slice(0, 100)}${st.length ? ` [${st.join('; ')}]` : ''}`)
  }
  const mine = b.work[sid]
  if (!mine) lines.push('Your own row of In work is not set (op work).')
  else { const open = stepsOf(mine).filter((x) => !x.done); lines.push(`Your queue: ${open.length ? open.map((x, i) => `${i + 1}. ${x.text.slice(0, 60)}`).join(' · ') : 'empty'}`) }
  return lines.join('\n')
}

export function boardTool(sid: string): Tool {
  return {
    name: 'board',
    description: 'Change your session\'s board (the Board tab beside the chat) with a list of small operations, applied in order; with no operations, read it. The answer gives the board in short form, with what the user did on each item. Operations: '
      + 'add {id, kind: decide|do|info|todo, title, body?, details?, progress?, options?, input?, later?, who?, blocks?, urgent?, important?, tag?, icon?, badge?, color?, section?, steps?, files?, sessions?} (adds, or replaces the item with that id; body: a short description, in markdown; details: longer markdown that shows when the user opens it; progress: {text?, at?, of?}, a short line on how far the work is, with a bar when at and of are numbers; icon: a Lucide icon name, in place of the kind\'s icon; badge: its state in a word or two, a pill beside the title; color: of the icon and the badge; steps: its checklist, each {text, who?, done?}, who: user, agent or a name; files: each {path, name?}, opened with a click); '
      + 'update {id, ...fields} (changes some fields; null clears details, progress, later, blocks, tag, icon, badge, color, section); progress {id?, text?, at?, of?} (sets only the progress of an item or a live entry, or with no id of your own row of In work, and does not mark the card as new; with no fields, takes it off); due {id} (a future decision or a to-do becomes due now); check {id, step, done?} (ticks a step of the checklist: its number, from 1, or the start of its text; done: false takes the tick off); '
      + 'reply {id, text} (your answer under the item, to a comment of the user); file {id, result, quote?, source?, files?, badge?, color?, icon?, details?} (moves it to Filed; it keeps its body, files, badge, color, icon and details unless you give others or null; on an item that is filed already, changes the fields you give; Codinger adds the user\'s reply and its message when it came on the board); '
      + 'remove {id}; live {id, label, value, url?, note?, lines?, session?, section?, icon?, badge?, color?, details?, progress?, files?} (as on an item; each line a string, or {text, note?, url?, image?}: details shown when the user points at it; image: an absolute path to a screenshot) / unlive {id} (You can test now; url can be a chrome:// page; lines: short lines the user reacts to one by one); '
      + 'your own row of In work, which a child\'s parent sees on its board too: work {now?, next?, files?, icon?, badge?, color?, details?, progress?} (sets what you do now, and the queue when given: each step a string or {text, done?}, and the steps you crossed off stay; files: your output, such as a report; the rest as on an item: what you do not give stays, null takes it off), step {text} (adds a step to the queue), done {step} (crosses off a step: its number among the open steps, from 1, or the start of its text; it stays in view with a line through it), unstep {step} (takes a step off that you will not do), clear_done {} (takes off the crossed-off steps); title {text}; '
      + 'sections {list: [{id, name?, icon?}]} (all the sections, in order: needs, later, live and work are the usual four, which you can rename; any other id is a section of your own, for the items and live entries that name it in section; icon: a Lucide icon name; an empty list gives the usual four again).',
    inputSchema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add', 'update', 'progress', 'due', 'check', 'reply', 'file', 'remove', 'live', 'unlive', 'work', 'step', 'done', 'unstep', 'clear_done', 'unwork', 'title', 'sections'] },
              id: { type: 'string' }, kind: { type: 'string', enum: BOARD_KINDS }, title: { type: 'string' }, body: { type: 'string' }, details: { type: ['string', 'null'] },
              progress: { type: ['object', 'null'], properties: { text: { type: 'string' }, at: { type: 'number' }, of: { type: 'number' } } }, at: { type: 'number' }, of: { type: 'number' },
              options: { type: 'array', items: { type: 'string' } }, input: { type: 'boolean' }, later: { type: ['string', 'null'] },
              who: { type: 'string', enum: ['user', 'agent'] }, blocks: { type: ['string', 'null'] }, urgent: { type: 'boolean' }, important: { type: 'boolean' }, tag: { type: ['string', 'null'] }, icon: { type: ['string', 'null'] }, badge: { type: ['string', 'null'] }, color: { type: ['string', 'null'], enum: [...BOARD_COLORS, null] }, section: { type: ['string', 'null'] },
              steps: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, who: { type: 'string' }, done: { type: 'boolean' } }, required: ['text'] } },
              files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path'] } }, done: { type: 'boolean' },
              list: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, icon: { type: 'string' } }, required: ['id'] } },
              sessions: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, result: { type: 'string' }, quote: { type: 'string' },
              source: { type: 'string' }, label: { type: 'string' }, value: { type: 'string' }, url: { type: 'string' }, note: { type: 'string' },
              now: { type: 'string' }, next: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' }, done: { type: 'boolean' } }, required: ['text'] }] } }, step: { type: ['number', 'string'] }, lines: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' }, note: { type: 'string' }, url: { type: 'string' }, image: { type: 'string' } }, required: ['text'] }] } }, session: { type: 'string' },
            },
            required: ['op'],
          },
        },
      },
    },
    run: (args) => {
      const ops: BoardOp[] = Array.isArray(args?.ops) ? args.ops : []
      const b = structuredClone(boardOf(sid))
      if (!ops.length) return summary(b, sid)
      const before = new Set(boardOf(sid).items.filter(blocking).map((i) => i.id))
      // A path under the session's directory becomes a whole one: a child's row shows on its parent's board too.
      const cwd = deps.meta(sid)?.cwd, missing: string[] = []
      const whole = (p: string) => {
        const at = p.startsWith('~') || path.isAbsolute(p) || !cwd ? p : path.join(cwd, p)
        if (path.isAbsolute(at) && !fs.existsSync(at) && !fs.existsSync(at.replace(/(:\d+){1,2}$/, ''))) missing.push(`files: no file at "${at}"`)
        return at
      }
      for (const o of ops as { files?: unknown }[]) if (Array.isArray(o.files)) o.files = o.files.map((x) => typeof x === 'string' ? whole(x) : typeof x?.path === 'string' ? { ...x, path: whole(x.path) } : x)
      const notes = [...applyOps(b, ops, sid), ...missing]
      // A screenshot on a line is copied into Codinger's images, so the page can show it.
      for (const e of b.live) for (const l of e.lines ?? []) if (typeof l !== 'string' && l.image && !l.image.startsWith('/api/images/')) {
        const got = copyImage(l.image)
        if (got) l.image = got
        else { notes.push(`live ${e.id}: no image at "${l.image}" (give an absolute path to a PNG, JPEG, GIF or WebP file under 8 MB)`); delete l.image }
      }
      save(sid, b)
      // An item that now holds back work reaches the user outside the board too.
      const m = deps.meta(sid)
      for (const i of b.items) if (blocking(i) && !before.has(i.id)) deps.push?.({ title: m?.title ?? 'Board', body: `Blocks work: ${stripIcons(i.title)}`.slice(0, 180), session: sid })
      // A child's row goes on its parent's board too.
      const work = ops.filter((o) => ['work', 'unwork', 'step', 'done', 'unstep', 'clear_done'].includes(o.op) || (o.op === 'progress' && !o.id))
      const parent = deps.meta(sid)?.parentId
      if (work.length && parent && parent !== sid) {
        const pb = structuredClone(boardOf(parent))
        if (b.work[sid]) pb.work[sid] = b.work[sid]; else delete pb.work[sid]
        pb.updated = Date.now()
        save(parent, pb)
      }
      return [...notes, summary(b, sid)].join('\n')
    },
  }
}

// An image file on this machine, copied into Codinger's images (content-addressed): its address, or null.
function copyImage(file: string): string | null {
  const type = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' } as Record<string, string>)[path.extname(file).toLowerCase()]
  try {
    if (!type || !path.isAbsolute(file) || fs.statSync(file).size > 8 * 1024 * 1024) return null
    return saveImage(`data:${type};base64,${fs.readFileSync(file).toString('base64')}`).url
  } catch { return null }
}

// The user's replies in a message that went (seq): each one goes on its item, as the user's last
// word in its thread, and acknowledgments and hides as the item's state.
export function recordReplies(sid: string, parts: Part[], seq: number) {
  const mine = parts.filter((p): p is Extract<Part, { kind: 'board' }> => p.kind === 'board')
  // Comments and reactions on passages of the board (FileNotes.tsx, BOARD_PATH): each goes in its item's thread.
  const notes = parts.flatMap((p) => p.kind === 'review' ? p.comments.filter((c) => c.path === BOARD_PATH && c.code && c.text.trim()) : [])
  if (!mine.length && !notes.length) return
  const b = structuredClone(boardOf(sid))
  const now = Date.now()
  for (const p of mine) for (const r of p.items) {
    const it = b.items.find((i) => i.id === r.id)
    if (!it) continue
    // By id and text: the agent may have changed the list since.
    if (r.act === 'tick') for (const t of r.ticks ?? []) {
      const s = it.steps?.find((s) => s.id === t.id && s.text === t.text)
      if (s) { if (t.done) s.done ??= now; else delete s.done }
    }
    if (r.act === 'ack') it.ack = now
    else if (r.act === 'hide') it.hidden = now
    if (r.act === 'reply' || r.act === 'done' || r.act === 'delegate' || (r.act === 'hide' && r.text?.trim())) {
      const text = [r.act === 'done' ? 'Done' : r.act === 'delegate' ? 'You decide' : '', r.choices?.length ? `Chose: ${r.choices.join('; ')}` : '', r.text?.trim() ?? '', r.images ? `[${r.images} image${r.images === 1 ? '' : 's'}]` : ''].filter(Boolean).join(' · ')
      it.thread = [...(it.thread ?? []), { from: 'user' as const, text, t: now, seq }].slice(-40)
      it.reply = { ...(r.choices?.length ? { choices: r.choices } : {}), ...(r.text?.trim() ? { text: r.text.trim() } : {}), ...(r.images ? { images: r.images } : {}), seq, t: now }
    }
  }
  for (const c of notes) {
    const it = b.items.find((i) => i.id === c.code)
    if (!it) continue
    const q = (c.quote ?? '').replace(/\s+/g, ' ').trim()
    // A reaction is an answer too: the agent must act on it.
    const said = c.reaction ? `Reacted ${c.text.trim()}` : c.text.trim()
    const text = q && q !== it.title ? `On "${q.slice(0, 120)}": ${said}` : said
    it.thread = [...(it.thread ?? []), { from: 'user' as const, text, t: now, seq }].slice(-40)
  }
  b.updated = now
  save(sid, b)
}

// Sent unseen with the next message (server/index.ts hiddenFor): the items whose reply the agent left.
export function unhandledNote(sid: string): string | null {
  if (!fs.existsSync(fileOf(sid)) && !cache.has(sid)) return null
  const left = boardOf(sid).items.filter(unhandled)
  if (!left.length) return null
  return `[Codinger] Board items with a reply from the user that you have not handled: ${left.map((i) => `\`${i.id}\``).join(', ')}. File each one (op file), change it (op update), or remove it.`
}

// ---- items Codinger keeps by itself ------------------------------------------------------

// A session that waits for the user's permission, or has a critical item the user has not
// answered, holds back its work. Codinger puts that on the session's own board (when it uses one)
// and on its parent's, with a link to the session, and takes it off when it is answered.
// waiting: what the session waits on, for the body. tell: a note to the parent, once for each wait
// longer than TELL_AFTER (mail.ts noteFrom).
type Live = { meta: SessionMeta; waiting(): string }
const TELL_AFTER = 90_000
const since = new Map<string, number>()   // by session: when its wait for a permission began
const told = new Set<string>()
let autoBoards: Set<string> | null = null   // boards with items of Codinger's
export function syncAuto(list: Live[], tell: (child: string, parent: string, text: string) => void) {
  if (!autoBoards) {
    autoBoards = new Set()
    try { for (const f of fs.readdirSync(DIR)) if (f.endsWith('.json') && fs.readFileSync(path.join(DIR, f), 'utf8').includes('"auto"')) autoBoards.add(f.slice(0, -5)) } catch { /* none */ }
  }
  const now = Date.now()
  const want = new Map<string, BoardItem[]>()   // by board
  const add = (board: string, it: BoardItem) => { want.set(board, [...(want.get(board) ?? []), it]) }
  for (const { meta: m, waiting } of list) {
    if (m.archived || m.kind !== 'worker') continue
    const perm = m.status === 'permission'
    if (perm && !since.has(m.id)) since.set(m.id, now)
    if (!perm) { since.delete(m.id); told.delete(m.id) }
    const link = `[${m.title.replace(/[[\]]/g, '')}](session:${m.id})`
    const items: BoardItem[] = []
    if (perm) items.push({ id: `auto-permission-${m.id}`, kind: 'do', auto: 'permission', urgent: true, title: `Approve or deny the waiting command in ${link}`, body: waiting(), blocks: `the work of ${m.title}`, sessions: [m.id], since: since.get(m.id)!, changed: since.get(m.id)! })
    if (m.pendingCritical) items.push({ id: `auto-critical-${m.id}`, kind: 'do', auto: 'critical', urgent: true, title: `Answer the critical item in ${link}`, blocks: `the work of ${m.title}`, sessions: [m.id], since: now, changed: now })
    if (!items.length) continue
    if (boardUsed(boardOf(m.id))) for (const it of items) add(m.id, it)
    if (m.parentId && deps.meta(m.parentId)) for (const it of items) add(m.parentId, it)
    if (perm && m.parentId && !told.has(m.id) && now - since.get(m.id)! > TELL_AFTER) {
      told.add(m.id)
      tell(m.id, m.parentId, `[Codinger] ${m.title} has waited ${Math.round((now - since.get(m.id)!) / 60_000) || 1} min for the user's permission: ${waiting() || 'a tool call'}. It is on your board, and the user got a push. Tell the user if it needs more than an OK.`)
    }
  }
  for (const board of new Set([...autoBoards, ...want.keys()])) {
    const b = boardOf(board)
    const mine = want.get(board) ?? []
    const keep = b.items.filter((i) => !i.auto || mine.some((x) => x.id === i.id))
    const added = mine.filter((x) => !b.items.some((i) => i.id === x.id))
    if (keep.length === b.items.length && !added.length) continue
    const nb = structuredClone(b)
    // An item that keeps its place keeps its since; the new ones go first.
    nb.items = [...added, ...keep]
    nb.updated = now
    save(board, nb)
    if (added.length) autoBoards.add(board)
    if (!nb.items.some((i) => i.auto)) autoBoards.delete(board)
  }
}
