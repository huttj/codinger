// The Board tab (docs/board-design.md, shared/board.ts): what the agent keeps for the user to
// attend to now. Sections with a band each (a click folds one): Needs you, Later, You can test now,
// In work, or those the agent chose (sectionsOf); the filed items in an archive view with the same sections and columns (a button in the top bar). Cards of different priority fill each column from the top, then the next column;
// cards of the same priority pack tight (Pack). A selection comments as in the Files tab
// (FileNotes.tsx, with no gutter): each passage has data-line (a number from its item and part, so that
// it stays when the board changes). The kind icon of a card is its reaction button (KindReact). The
// other actions on an item (a choice, a value, Got it, Done, You decide, Hide) are drafts
// (store.ts BoardDraft). All go with the next message, from the chat's Send or the board's own.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, boardDraft, changed, composerKey, composerOf, media, draftsOf, dropBoardDraft, hasContent, isCommand, loadBoard, localId, machineOf, removeDraft, requestSend, select, sendCount, setBoardDraft, setPanel, tickStep, useKey, useStore, type BoardDraft, type LineDraft } from '../store.ts'
import { answered, BOARD_PATH, BOARD_TAGS, blocking, boardUsed, lineText, sectionOfFiled, sectionOfItem, sectionOfLive, sectionsOf, stepsOf, type BoardColor, type BoardFile, type BoardItem, type BoardSection, type CardLook, type FiledItem, type LiveEntry } from '../../../shared/board.ts'
import { ICON_CODE, stripIcons } from '../../../shared/lucidetext.ts'
import { renderInline, renderText, timeAgo } from '../util.ts'
import { addLine } from '../review.ts'
import { RichInput } from './Inputs.tsx'
import { FileTypeIcon, LOCAL_HREF, isDoc, openFile } from './FileBrowser.tsx'
import { FileNotes } from './FileNotes.tsx'
import { EmojiPicker } from './EmojiPicker.tsx'
import { lastEmoji, topEmoji, usedEmoji } from '../emoji.ts'
import { Lucide } from './BoardIcons.tsx'
import { WsIcon } from './WorkspaceIcons.tsx'
import { critterUrl } from '../critterIcon.tsx'
import { sessionUrl } from '../url.ts'
import { IconText } from './IconText.tsx'
import { ChevronIcon, CommentIcon, PlusIcon, UndoIcon, XIcon } from './Icons.tsx'
import type { Task } from '../../../shared/types.ts'
import '../board.css'

const session = (id: string) => renderInline(`[](session:${id})`)

// When the user last saw each board (this browser): items changed after it count on the tab (BoardCount).
const seenKey = (sid: string) => `codinger.boardSeen.${sid}`
const seenAt = (sid: string) => Number(localStorage.getItem(seenKey(sid)) ?? 0)

// The order of the sections after you dragged one (this browser): one order for every board with the
// usual sections; a board with the agent's own sections has its own. A new
// section goes at the end. Needs you is always first.
const ORDER_KEY = 'codinger.board.order'
const savedOrder = (key: string, ids: string[]): string[] => {
  try {
    const o = JSON.parse(localStorage.getItem(key) ?? '[]') as string[]
    return Array.isArray(o) ? [...o.filter((k) => ids.includes(k)), ...ids.filter((k) => !o.includes(k))] : ids
  } catch { return ids }
}

// The layout, which the board makes itself. Needs you is at the top left, as wide as its cards need; each
// other section is one column wide, and goes in order where there is the most room: beside it or under it.
// n: how many columns fit; cols: the other sections in each column that the board uses (fewer when there
// are few sections); the first `wide` columns are under Needs you.
type Columns = string[][]
type Layout = { sig: string; counts: string; n: number; wide: number; cols: Columns }
// The columns of Needs you, of n. On a wide board at least one column stays for the rest.
const wideOf = (n: number, cards: number, small: boolean) => small || cards < 2 ? 1 : Math.min(n > 2 ? n - 1 : n, cards < 6 ? 2 : 3)
// needs: how far down the cards of Needs you go in each of its columns.
function layOut(ids: string[], n: number, wide: number, needs: number[], height: (id: string) => number): { cols: Columns; tall: number } {
  const cols: Columns = Array.from({ length: n }, () => []), tall = cols.map((_, c) => c < wide ? needs[c] ?? 0 : 0)
  for (const k of ids) {
    const c = tall.indexOf(Math.min(...tall))
    cols[c].push(k)
    tall[c] += height(k)
  }
  return { cols, tall: Math.max(...tall) }
}
// The sections on view in a layout made before: one that is new goes at the end of the shortest column.
function fillColumns(cols: Columns, ids: string[]): Columns {
  const next = cols.map((c) => c.filter((k) => ids.includes(k)))
  for (const k of ids) if (!next.some((c) => c.includes(k))) next.reduceRight((a, c) => c.length < a.length ? c : a).push(k)
  return next
}
const typingIn = (el: HTMLElement) => el.contains(document.activeElement) && !!document.activeElement?.matches('input, textarea, [contenteditable]')

// The columns after you dragged a section (this browser), for each number of columns that a board uses.
const savedCols = (key: string): Record<string, Columns> => { try { return (JSON.parse(localStorage.getItem(`${key}.cols`) ?? '{}') ?? {}) as Record<string, Columns> } catch { return {} } }

// You arranged the sections of this board: then its header has a button to go back to the automatic layout.
const isArranged = (key: string) => localStorage.getItem(key) !== null || localStorage.getItem(`${key}.cols`) !== null
const clearArranged = (key: string) => { localStorage.removeItem(key); localStorage.removeItem(`${key}.cols`); changed() }

// Where a dragged section goes: in a column, before a section, or at the end (null). last: the section
// above that end, if the column has one.
type Drop = { col: number; before: string | null; last?: string }

const OWN_ICONS: Record<string, string> = { needs: 'decide', later: 'later', live: 'live', work: 'work' }

// The size of the picture of a section you drag.
const GHOST = 0.35

// The sections you folded, on every board (this browser).
const FOLD_KEY = 'codinger.board.folded'
const foldedSet = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]')) } catch { return new Set<string>() } }

// The cards you minimized to their title, on each board (this browser): the version of each card then.
// A card with another version, because the agent updated it, shows whole again.
const MINI_KEY = 'codinger.board.mini'
const minis = new Map<string, Record<string, number>>()
function minisOf(sid: string): Record<string, number> {
  let m = minis.get(sid)
  if (!m) {
    try { m = JSON.parse(localStorage.getItem(`${MINI_KEY}.${sid}`) ?? '{}') as Record<string, number> } catch { m = {} }
    minis.set(sid, m)
  }
  return m
}
function setMini(sid: string, key: string, version: number | null) {
  const { [key]: _, ...rest } = minisOf(sid)
  // The newest at the end; the oldest go first.
  const next = Object.fromEntries(Object.entries(version == null ? rest : { ...rest, [key]: version }).slice(-300))
  minis.set(sid, next)
  localStorage.setItem(`${MINI_KEY}.${sid}`, JSON.stringify(next))
  changed()
}
// The rows of In work that you dismissed are kept in the same way.
const goneKey = (id: string) => `gone:work:${id}`
// For a card with no time of its last change: a number from what it says. Its progress does not count.
const versionOf = (card: CardLook) => lineOf(JSON.stringify({ ...card, progress: undefined }))

// The line number of a passage for comments (FileNotes.tsx): from its item and part, so that a
// comment stays on its passage when the board changes around it.
function lineOf(key: string): number {
  let h = 5381
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0
  return (h % 2_000_000_000) + 1
}
const P = (key: string) => { const n = String(lineOf(key)); return { 'data-line': n, 'data-end': n } }

// The age of an item, short: "now", "13m", "3h", "2d".
export function ago(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60_000)
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 60 * 24 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export function Board({ sid, visible = true }: { sid: string; visible?: boolean }) {
  const st = useStore()
  useEffect(() => loadBoard(sid), [sid])
  const b = st.boards[sid]
  useEffect(() => { if (visible && b) { localStorage.setItem(seenKey(sid), String(Date.now())); changed() } }, [visible, b?.updated, sid])
  const box = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const [, setTick] = useState(0)
  // How many columns: 1 to 4, each 300px or more.
  const [ncols, setNcols] = useState(1)
  const [folded, setFolded] = useState(foldedSet)
  const list = b ? sectionsOf(b) : []
  const orderKey = b?.sections ? `${ORDER_KEY}.${sid}.auto` : `${ORDER_KEY}.auto`
  const order = savedOrder(orderKey, b?.sections ? list.map((s) => s.id) : ['needs', 'live', 'work', 'later'])
  // The agent's own sections fold on this board only.
  const foldKey = (k: string) => k in OWN_ICONS ? k : `${sid}:${k}`
  const [drag, setDrag] = useState<{ from: string; to: Drop | null } | null>(null)
  // The archive: the filed items, newest first, in the sections and columns of the board.
  // A click on the Board tab leaves it too (SessionView.tsx again).
  const archive = !!st.boardFiled[sid]
  const setArchive = (on: boolean) => { st.boardFiled = { ...st.boardFiled, [sid]: on }; changed() }
  // A press on a band: a click folds its section; a drag (5px or more) moves it to
  // another place in the order. Needs you stays first.
  const grab = (k: string, click: () => void) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    if (k === 'needs') { document.addEventListener('pointerup', (u) => { if ((u.target as Element).closest?.('[data-section="needs"] > .board-band')) click() }, { once: true }); return }
    const x0 = e.clientX, y0 = e.clientY
    let moving = false, to: Drop | null = null
    // A small picture of the whole section follows the pointer, as a row does in the sidebar.
    let ghost: HTMLElement | null = null, grabAt = { x: 0, y: 0 }
    const sectionEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-section]')
    const move = (m: PointerEvent) => {
      if (!moving && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return
      if (!moving && sectionEl) {
        ghost = document.createElement('div')
        ghost.className = 'board-ghost'
        // A folded section shows its content in the picture (it is in the page, hidden).
        const copy = sectionEl.cloneNode(true) as HTMLElement
        copy.classList.remove('closed', 'dragging', 'drop')
        copy.querySelector(':scope > .board-section-body')?.removeAttribute('hidden')
        copy.style.width = `${sectionEl.offsetWidth}px`
        ghost.style.width = `${sectionEl.offsetWidth * GHOST}px`
        ghost.append(copy)
        document.body.append(ghost)
        // Exactly as tall as the small picture (a scaled element keeps its full height in the page).
        ghost.style.height = `${Math.min(copy.getBoundingClientRect().height, 320)}px`
        document.body.classList.add('board-dragging')
        // The picture is the section at GHOST of its size; the point you grabbed stays under the pointer.
        const r = sectionEl.getBoundingClientRect()
        grabAt = { x: (x0 - r.left) * GHOST, y: (y0 - r.top) * GHOST }
      }
      moving = true
      if (ghost) ghost.style.transform = `translate(${m.clientX - grabAt.x}px, ${m.clientY - grabAt.y}px)`
      // Where it goes: in the column under the pointer, before the first section whose middle is below the
      // pointer, else at the end. No line shows where the section is already.
      const cols = [...(sectionEl?.closest('.board-body')?.querySelectorAll<HTMLElement>('.board-col') ?? [])]
      const col = cols.findIndex((c) => { const r = c.getBoundingClientRect(); return m.clientX >= r.left && m.clientX <= r.right })
      to = null
      if (col >= 0) {
        const all = [...cols[col].querySelectorAll<HTMLElement>('[data-section]')], own = all.findIndex((x) => x.dataset.section === k)
        const next = all.findIndex((x) => { const r = x.getBoundingClientRect(); return m.clientY < r.top + r.height / 2 }), at = next < 0 ? all.length : next
        if (own < 0 || (at !== own && at !== own + 1)) to = { col, before: all[at]?.dataset.section ?? null, last: all.at(-1)?.dataset.section }
      }
      setDrag({ from: k, to })
    }
    const up = () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      ghost?.remove()
      document.body.classList.remove('board-dragging')
      setDrag(null)
      if (!moving) return click()
      if (!to) return
      const { col, before, last } = to, now = plan.current!.now.map((c) => c.filter((x) => x !== k))
      now[col].splice(before === null ? now[col].length : now[col].indexOf(before), 0, k)
      // A section that does not show now keeps its column.
      const saved = savedCols(orderKey), was = saved[now.length] ?? []
      was.forEach((c, i) => c.forEach((x) => { if (!now.some((y) => y.includes(x))) now[i]?.push(x) }))
      localStorage.setItem(`${orderKey}.cols`, JSON.stringify({ ...saved, [now.length]: now }))
      // For the other numbers of columns: next to the same section in the order.
      const next = order.filter((x) => x !== k), near = before ?? last
      if (near) { next.splice(next.indexOf(near) + (before ? 0 : 1), 0, k); localStorage.setItem(orderKey, JSON.stringify(next)) }
      changed()
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }
  const fold = (k: string) => {
    const next = new Set(folded)
    if (next.has(k)) next.delete(k); else next.add(k)
    localStorage.setItem(FOLD_KEY, JSON.stringify([...next]))
    setFolded(next)
  }
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(() => { const w = el.clientWidth; setNcols(Math.max(1, Math.min(4, Math.floor((w + 12) / 312)))) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!b])
  // The layout changes when a section comes or goes, or when Needs you gets another width; also when the
  // number of cards changes and another layout is much shorter. It never changes while you type in a card.
  const plan = useRef<{ sig: string; counts: string; ids: string[]; use: number; wide: number; now: Columns; kept?: Columns } | null>(null)
  useLayoutEffect(() => {
    const el = root.current, p = plan.current
    if (!el || !p || !el.clientWidth || (layout?.sig === p.sig && layout.counts === p.counts)) return
    if (layout?.n === ncols && typingIn(el)) return
    const at = (k: string) => el.querySelector<HTMLElement>(`[data-section="${CSS.escape(k)}"]`)
    const height = (k: string) => (at(k)?.offsetHeight ?? 0) + 10
    // Needs you by its cards, which are one column wide in each width it can have.
    const cards = [...at('needs')?.querySelectorAll<HTMLElement>('.board-section-body:not([hidden]) :is(.board-item, .bf-row)') ?? []]
    const needs = Array.from({ length: p.wide }, () => cards.length ? 45 : height('needs'))
    for (const c of cards) needs[needs.indexOf(Math.min(...needs))] += c.offsetHeight + 10
    const next = p.kept ? { cols: fillColumns(p.kept, p.ids), tall: 0 } : layOut(p.ids, p.use, p.wide, needs, height)
    if (!p.kept && layout?.sig === p.sig) {
      const tall = Math.max(...p.now.map((c, i) => c.reduce((a, k) => a + height(k), i < p.wide ? needs[i] : 0)))
      if (next.tall > tall * 0.8) next.cols = p.now
    }
    setLayout({ sig: p.sig, counts: p.counts, n: ncols, wide: p.wide, cols: next.cols })
  })
  // A column under Needs you starts right under the last card above it, not under the longest column of
  // cards. Again when a card changes its size or its place.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const seen = new Set<Element>()
    const tuck = () => {
      const needs = el.querySelector<HTMLElement>('.board-main > [data-section]'), under = [...el.querySelectorAll<HTMLElement>('.board-under > .board-col')]
      if (!needs) { for (const c of under) c.style.marginTop = ''; return }
      const cards = [...needs.querySelectorAll<HTMLElement>('.board-section-body:not([hidden]) :is(.board-item, .bf-row, .board-card)')]
      for (const x of [needs, ...cards]) if (!seen.has(x)) { seen.add(x); ro.observe(x) }
      const at = cards.map((x) => x.getBoundingClientRect()), end = needs.getBoundingClientRect().bottom, band = needs.firstElementChild!.getBoundingClientRect().bottom
      for (const c of under) {
        const r = c.getBoundingClientRect(), mid = (r.left + r.right) / 2
        const gap = end - Math.max(band, ...at.filter((q) => q.left <= mid && q.right >= mid).map((q) => q.bottom))
        c.style.marginTop = under.length > 1 && gap > 0.5 ? `${-gap}px` : ''
      }
    }
    const ro = new ResizeObserver(tuck)
    tuck()
    return () => ro.disconnect()
  })
  const send = <BoardSend sid={sid} />

  if (!b || !boardUsed(b)) {
    const asked = boardDraft(sid, '', 'ask')
    return (
      <div className="board board-empty" data-pid="board">
        {!b ? <p className="muted">Loading…</p> : asked ? <>
          <p>Your request for a board goes with your next message.</p>
          <div className="board-row">{send}<button className="reply-btn" onClick={() => dropBoardDraft(sid, '')}><UndoIcon size={13} /> Undo</button></div>
        </> : <>
          <p className="muted">This session has no board.</p>
          <button className="reply-btn" data-pid="board-ask" onClick={() => setBoardDraft(sid, '', '', 'ask')}><Lucide name="board" size={13} /> Ask for a board</button>
        </>}
      </div>
    )
  }

  const shown = b.items.filter((i) => !i.hidden)
  // What you answered goes last. Most important first: what blocks work, then what holds something back, then decisions,
  // actions and info; else in the agent's order. Important items before the rest of their rank.
  // In a section of the agent's own, what is for later comes after the rest.
  const KIND_RANK = { decide: 0, do: 1, todo: 1, info: 2 }
  const rank = (i: BoardItem) => (answered(i) ? 40 : 0) + (i.later && sectionOfItem(b, i) !== 'later' ? 20 : 0) + (blocking(i) ? 0 : 10) + (i.blocks ? 0 : 5) + (i.important ? 0 : 3) + KIND_RANK[i.kind]
  const sorted = (list: BoardItem[]) => [...list].sort((x, y) => rank(x) - rank(y) || b.items.indexOf(x) - b.items.indexOf(y))
  const card = (i: BoardItem) => <ItemCard key={i.id} sid={sid} item={i} />
  // Cards of one priority pack tight; cards of different priorities keep their order, column by column.
  const prio = (i: BoardItem) => answered(i) ? 'answered' : `${blocking(i)}${!!i.blocks}${!!i.important}`
  const cards = (list: BoardItem[]) => {
    const s = sorted(list)
    return new Set(s.map(prio)).size <= 1 ? <Pack keys={s.map((i) => i.id)}>{s.map(card)}</Pack> : <div className="board-cols">{s.map(card)}</div>
  }
  // The row of an archived session stays until you dismiss it (Work); then it is with the filed items. It
  // comes back when the session does, or when its row changes.
  const dismissed = (id: string) => id !== sid && minisOf(sid)[goneKey(id)] === b.work[id].t && !!st.sessions.find((x) => x.id === id || localId(x.id) === id)?.archived
  const work = Object.keys(b.work).filter((id) => !dismissed(id)), oldWork = Object.keys(b.work).filter(dismissed)
  const hidden = b.items.filter((i) => i.hidden)
  const iconOf = (k: string, icon?: string) => icon ? <WsIcon name={icon} size={13} /> : <Lucide name={OWN_ICONS[k] ?? 'board'} size={13} />
  // A section with nothing in it does not show; Needs you and You can test now say so in their band, unless
  // the agent chose sections and left them out.
  const section = ({ id: k, name, icon }: BoardSection): React.ReactNode => {
    const items = shown.filter((i) => sectionOfItem(b, i) === k), live = b.live.filter((e) => sectionOfLive(b, e) === k)
    const chosen = !b.sections || b.sections.some((s) => s.id === k)
    let n: number | undefined = items.filter((i) => !answered(i)).length, body: React.ReactNode, note: string | undefined
    if (k === 'work') { if (!work.length) return null; n = work.length; body = <Work sid={sid} ids={work} /> }
    else if (k === 'live') { if (!live.length && !chosen) return null; n = undefined; body = <Live sid={sid} />; if (!live.length) note = 'Nothing to test now' }
    else if (k === 'needs') { if (!items.length && !chosen) return null; body = cards(items); if (!items.length) note = 'Nothing needs you now' }
    else { if (!items.length && !live.length) return null; n += live.length; body = <>{items.length > 0 && cards(items)}{live.length > 0 && <LiveCards sid={sid} list={live} />}</> }
    return <Section key={k} k={k} foldKey={foldKey(k)} grab={grab} drag={drag} icon={iconOf(k, icon)} text={name} n={n} note={note} folded={folded} fold={fold}>{body}</Section>
  }
  const sections: Record<string, React.ReactNode> = Object.fromEntries(list.map((s) => [s.id, section(s)]))
  // The archive has the same layout, also for a section that shows only there. It folds on its own.
  const filedSection = ({ id: k, name, icon }: BoardSection): React.ReactNode => {
    const gone = hidden.filter((i) => sectionOfItem(b, i) === k), filed = b.filed.filter((f) => sectionOfFiled(b, f) === k)
    const rows = k === 'work' ? oldWork : []
    if (!gone.length && !filed.length && !rows.length) return null
    return <Section key={k} k={k} foldKey={`filed:${foldKey(k)}`} grab={grab} drag={drag} icon={iconOf(k, icon)} text={name} n={gone.length + filed.length + rows.length} folded={folded} fold={fold}>{rows.length > 0 && <Work sid={sid} ids={rows} />}{gone.length + filed.length > 0 && <Filed sid={sid} filed={filed} hidden={gone} />}</Section>
  }
  const drawn = archive ? Object.fromEntries(list.map((s) => [s.id, filedSection(s)])) : sections
  const inNeeds = archive ? [] : shown.filter((i) => sectionOfItem(b, i) === 'needs')
  const waiting = inNeeds.filter((i) => !answered(i))
  const nNeeds = archive ? hidden.filter((i) => sectionOfItem(b, i) === 'needs').length + b.filed.filter((f) => sectionOfFiled(b, f) === 'needs').length : waiting.length
  const small = folded.has(`${archive ? 'filed:' : ''}${foldKey('needs')}`) || (inNeeds.length > 0 && waiting.every((i) => minisOf(sid)[i.id] === i.changed))
  const ids = order.filter((k) => k !== 'needs' && drawn[k])
  const wantWide = drawn.needs ? wideOf(ncols, nNeeds, small) : 0
  const own = layout?.n === ncols ? layout : null
  const wide = !drawn.needs ? 0 : Math.max(1, own?.wide ?? wantWide)
  // A section that is only its band gets no column of its own: the next section goes under it.
  const bare = (k: string) => !archive && ((k === 'needs' && !inNeeds.length) || (k === 'live' && !b.live.some((e) => sectionOfLive(b, e) === 'live')))
  const use = Math.max(1, Math.min(ncols, (drawn.needs && !bare('needs') ? wantWide : 0) + ids.filter((k) => !bare(k)).length))
  // The columns as you arranged them, if you did.
  const saved = savedCols(orderKey)[use], kept = Array.isArray(saved) && saved.length === use ? saved : undefined
  const columns = own ? fillColumns(own.cols, ids) : kept ? fillColumns(kept, ids) : layOut(ids, use, wantWide, Array(wantWide).fill(bare('needs') ? 35 : 300), (k) => bare(k) ? 35 : 200).cols
  plan.current = {
    sig: [sid, archive, ncols, use, wantWide, ...ids, JSON.stringify(kept)].join('|'), counts: [nNeeds, b.items.length, b.live.length, work.length, b.filed.length].join(), ids, use, wide: wantWide, now: columns, kept,
  }
  const column = (i: number) => <div key={i} className={`board-col${drag?.to?.col === i && !drag.to.last ? ' drop-end' : ''}`}>{columns[i].map((k) => drawn[k])}</div>
  const all = columns.map((_, i) => i)
  return (
    <div className="board" data-pid="board">
      <div className="board-top">
        <span className="board-title"><IconText text={b.title || 'Board'} /></span>
        <span className="muted board-updated">Updated {timeAgo(b.updated)}</span>
        <span className="grow" />
        {isArranged(orderKey) && (
          <button className="reply-btn board-archive-btn" data-pid="board-auto" data-tip="Undo your arrangement of the sections" onClick={() => clearArranged(orderKey)}><Lucide name="auto" size={13} /> Auto arrange</button>
        )}
        {(b.filed.length > 0 || hidden.length > 0 || oldWork.length > 0) && (
          <button className={`reply-btn board-archive-btn${archive ? ' on' : ''}`} data-pid="board-archive" aria-pressed={archive} onClick={() => setArchive(!archive)}>
            {archive ? <><ChevronIcon size={11} className="back" /> Board</> : <><Lucide name="filed" size={13} /> Filed <span className="board-n">{b.filed.length + hidden.length + oldWork.length}</span></>}
          </button>
        )}
        {send}
      </div>
      <div ref={box} className="board-box">
        {/* Needs you with the columns under it, then the columns beside it. The archive takes their place. */}
        <div ref={root} className={`board-body cols-${columns.length}`} onBlur={() => setTimeout(() => setTick((x) => x + 1))} onClick={(e) => { if (!openLocal(e, sid)) copyOnClick(e) }}>
          {wide > 0 && (
            <div key="main" className="board-main" style={{ flex: `${wide} 1 ${(wide - 1) * 12}px` }}>
              {drawn.needs}
              <div className="board-under">{all.slice(0, wide).map(column)}</div>
            </div>
          )}
          {all.slice(wide).map(column)}
        </div>
        <FileNotes sid={sid} path={BOARD_PATH} rel="Board" root={root} box={box} column={root} unit="[data-line]" gutter={false} deps={`${b.updated}:${[...folded].join()}:${ncols}:${wide}:${columns.join('|')}:${archive}`} reactions={false} />
      </div>
    </div>
  )
}

// A section: a band from edge to edge with its name; a click folds what is under it.
// foldKey: what the page keeps its fold under.
function Section({ k, foldKey, icon, text, n, note, folded, fold, grab, drag, children }: { k: string; foldKey: string; icon: React.ReactNode; text: string; n?: number; note?: string; folded: Set<string>; fold(k: string): void; grab(k: string, click: () => void): (e: React.PointerEvent) => void; drag: { from: string; to: Drop | null } | null; children: React.ReactNode }) {
  const closed = folded.has(foldKey)
  // Nothing in it: only its band, which says so.
  if (note) return (
    <section className={`board-section closed${drag?.from === k ? ' dragging' : ''}${drag?.to?.before === k ? ' drop' : drag?.to?.before === null && drag.to.last === k ? ' drop-after' : ''}`} data-pid={`board-${k}`} data-section={k}>
      <div className="board-band empty" onPointerDown={k === 'needs' ? undefined : grab(k, () => {})}>{icon} <span><IconText text={text} /></span><span className="board-none">{note}</span></div>
    </section>
  )
  return (
    <section className={`board-section${closed ? ' closed' : ''}${drag?.from === k ? ' dragging' : ''}${drag?.to?.before === k ? ' drop' : drag?.to?.before === null && drag.to.last === k ? ' drop-after' : ''}`} data-pid={`board-${k}`} data-section={k}>
      <button className="board-band" aria-expanded={!closed} onPointerDown={grab(k, () => fold(foldKey))} onClick={(e) => { if (e.detail === 0) fold(foldKey) }}>
        <ChevronIcon size={11} className="chevron" />{icon} <span><IconText text={text} /></span>{n ? <span className="board-n">{n}</span> : null}
      </button>
      <div className="board-section-body" hidden={closed}>{children}</div>
    </section>
  )
}

// A click on a link to a file on this machine opens it in the Files tab, as in a message.
function openLocal(e: React.MouseEvent, sid: string): boolean {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href]'), href = a?.getAttribute('href') ?? ''
  if (!a || a.classList.contains('session-link') || !LOCAL_HREF.test(href)) return false
  e.preventDefault()
  const p = decodeURI(href.split('#')[0])
  openFile(sid, p, false, undefined, undefined, isDoc(p))
  return true
}

// A click on a value in inline code, or on a value marked data-copy, copies it; not the end of a selection.
function copyOnClick(e: React.MouseEvent) {
  const t = e.target as HTMLElement
  if (t.closest('a, button, input, textarea, [contenteditable], .note-card') || getSelection()?.isCollapsed === false) return
  const el = t.closest<HTMLElement>('code, [data-copy]')
  if (!el || t.closest('pre')) return
  const text = el.dataset.copy ?? el.textContent ?? ''
  if (!text.trim()) return
  void navigator.clipboard.writeText(text.trim()).then(() => {
    el.classList.remove('copied'); void el.offsetWidth; el.classList.add('copied')
    setTimeout(() => el.classList.remove('copied'), 1200)
  })
}

// One card for every kind of item: the title with Hide (X) at its top right, the body, the choices
// or the box for a value, the thread, then a foot with the age, the category and the sessions at
// the left, and Reply and the primary action at the right. Reply opens a comment on the title, as
// in the chat. Only an item that blocks work is red; an important one has a glowing border.
const PRIMARY: Partial<Record<BoardItem['kind'], { act: BoardDraft['act']; label: string; icon?: string }>> = {
  info: { act: 'ack', label: 'Got it', icon: 'ack' },
  do: { act: 'done', label: 'Done', icon: 'ack' },
  decide: { act: 'delegate', label: 'You decide' },
}
const FOLDED: Record<string, string> = { ack: 'Got it', done: 'Done', delegate: 'You decide', hide: 'Hidden' }

function ItemCard({ sid, item }: { sid: string; item: BoardItem }) {
  useStore()
  const d = boardDraft(sid, item.id)
  const [open, setOpen] = useState(false)
  const set = (act: BoardDraft['act'], patch: Partial<Pick<BoardDraft, 'choices' | 'text' | 'images'>> = {}) => setBoardDraft(sid, item.id, item.title, act, patch)
  const undo = () => dropBoardDraft(sid, item.id)
  const changedSince = item.changed - item.since > 60_000
  const titlePlace: Place = { code: item.id, line: lineOf(`${item.id}:title`), quote: item.title }
  const primary = PRIMARY[item.kind] ?? (item.kind === 'todo' && item.who === 'user' ? PRIMARY.do : undefined)
  const pid = `board-item-${item.id}`
  // Got it, Done, You decide or hidden in this message: a line with Undo. Acknowledged before: its title only, soft, until a click.
  if (d && d.act !== 'reply') {
    return (
      <div className="board-item folded drafted" data-pid={pid}>
        <Lucide name={d.act === 'hide' ? 'hide' : 'ack'} size={13} />
        <span className="bi-title"><IconText text={item.title} /></span>
        <span className="muted bi-state">{FOLDED[d.act] ?? ''}</span>
        <button className="icon-btn" data-tip="Undo" onClick={undo}><UndoIcon size={13} /></button>
      </div>
    )
  }
  if (item.ack && !open) {
    return (
      <button className="board-item folded acked" data-pid={pid} onClick={() => setOpen(true)}>
        <Lucide name="ack" size={13} /><span className="bi-title"><IconText text={item.title} /></span>
      </button>
    )
  }
  // Answered: its title and your answer, until the agent changes the card; a click shows all of it.
  if (answered(item) && !open && !(d && hasContent(d))) {
    const from = item.thread!.findLastIndex((x) => x.from === 'agent') + 1
    const said = item.thread!.slice(from).map((x) => x.text.replace(/^Chose: /, '')).join(' · ')
    return (
      <button className="board-item sent" data-pid={pid} data-item={item.id} aria-expanded={false} onClick={() => setOpen(true)}>
        <span className="bi-head">
          <span className="bi-title"><Lucide name="send" size={13} /> <span dangerouslySetInnerHTML={{ __html: renderInline(item.title) }} /></span>
          <span className="card-ctl"><span className="bi-tag bi-badge">Sent</span></span>
        </span>
        <span className="bi-said"><b>You:</b> <IconText text={said} /></span>
      </button>
    )
  }
  const kindIcon = item.icon ? <WsIcon name={item.icon} size={13} /> : <Lucide name={item.kind} size={13} />
  const m = miniOf(sid, item.id, item.changed)
  const value = d?.act === 'reply' ? d : undefined
  const picked = new Set(value?.choices ?? [])
  const pick = (o: string) => set('reply', { choices: picked.has(o) ? [] : [o] })
  const last = item.thread?.at(-1)
  return (
    <div className={`board-item${answered(item) ? '' : blocking(item) ? ' urgent' : item.important ? ' important' : ''}${value && hasContent(value) ? ' drafted' : ''}${m.cls}`} data-pid={pid} data-item={item.id} data-note-box="" {...m.card}>
      <div className="bi-head">
        <div className="bi-title" {...P(`${item.id}:title`)} {...m.title}><ReactButton sid={sid} place={titlePlace} mode="icon" className={`bi-kindreact k-${item.kind}${item.color ? ` c-${item.color}` : ''}`} idle={kindIcon} /><span dangerouslySetInnerHTML={{ __html: renderInline(item.title) }} /></div>
        <span className="card-ctl">
          {m.mini && item.tag && <TagPill tag={item.tag} mini />}
          <Badge card={item} mini={m.mini} />
          {item.sessions?.map((s) => <Critter key={s} id={s} />)}
          <button className="icon-btn bi-hide" aria-label="Hide" data-pid={`board-hide-${item.id}`} onClick={() => set('hide')}><XIcon size={13} /></button>
        </span>
      </div>
      {!m.mini && <>
      {item.blocks && <div className="bi-blocks" {...P(`${item.id}:blocks`)}><Lucide name="blocks" size={13} /> <b>Holds back:</b> <IconText text={item.blocks} /></div>}
      {item.later && <div className="bi-later" {...P(`${item.id}:later`)}><IconText text={item.later} /></div>}
      {item.body && <CardText sid={sid} code={item.id} part={`${item.id}:body`} className="bi-body md" html={renderText(item.body)} />}
      <Progress sid={sid} id={item.id} card={item} />
      <Details sid={sid} code={item.id} id={item.id} text={item.details} />
      {item.steps?.length ? <Steps sid={sid} item={item} /> : null}
      {item.options?.length ? (
        <div className="bi-options">{item.options.map((o) => <button key={o} className={`chip${picked.has(o) ? ' on' : ''}`} onClick={() => pick(o)} dangerouslySetInnerHTML={{ __html: renderInline(o) }} />)}</div>
      ) : null}
      {/* The agent answers by changing the card, not in a thread under it. */}
      {last?.from === 'user' && <div className="muted bi-wait"><b>Sent:</b> <IconText text={last.text} /></div>}
      {/* An item that asks for a value has its own box for it, from the start: it does not move the card. */}
      {item.input && (
        <div className="bi-box">
          <RichInput value={value?.text ?? ''} onChange={(t) => set('reply', { text: t })} images={value?.images ?? []} onImages={(images) => set('reply', { images })} placeholder="Type or paste here" minRows={1} />
        </div>
      )}
      <Foot>
        {item.tag && <TagPill tag={item.tag} />}
        <span className="bi-time" data-tip={changedSince ? `Changed ${timeAgo(item.changed)}, added ${timeAgo(item.since)}` : undefined}>{ago(changedSince ? item.changed : item.since)}</span>
        <span className="grow" />
        <Files sid={sid} files={item.files} />
        {(item.ack || answered(item)) && <button className="reply-btn" onClick={() => setOpen(false)}>Fold</button>}
        {value && hasContent(value) && <button className="reply-btn bi-clear" aria-label="Clear" data-short="Clear" data-step="1" onClick={undo}><UndoIcon size={13} /> <span>Clear</span></button>}
        {item.auto && item.sessions?.[0] && <button className="reply-btn bi-primary" onClick={() => select(item.sessions![0])}><Lucide name="go" size={13} /> Go to the session</button>}
        {primary && !item.ack && !item.auto && !(item.kind === 'decide' && item.later) && <button className="reply-btn bi-primary" data-pid={`board-${primary.act}-${item.id}`}
          // An item that asks for a value is done only with one, which goes with it.
          disabled={!!item.input && !(value && hasContent(value))}
          onClick={() => set(primary.act, item.input && value ? { text: value.text, images: value.images } : {})}>{primary.icon && <Lucide name={primary.icon} size={13} />} {primary.label}</button>}
      </Foot>
      </>}
    </div>
  )
}

// The title of a card minimizes it: a click on it (not on a link or a button in it, and not the end of a
// selection), or Enter. A minimized card is the same card with its first line only, so that nothing in it
// moves; a click anywhere on it shows it whole.
function miniOf(sid: string, id: string, version: number) {
  const mini = minisOf(sid)[id] === version
  const act = () => setMini(sid, id, mini ? null : version)
  const props = {
    role: 'button', tabIndex: 0, 'aria-expanded': !mini, 'data-pid': `board-${mini ? 'mini' : 'min'}-${id}`, 'data-title': '',
    onClick: (e: React.MouseEvent) => { if (!(e.target as Element).closest('a, button, code') && getSelection()?.isCollapsed !== false) act() },
    onKeyDown: (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); act() } },
  }
  return { mini, cls: mini ? ' mini' : '', card: mini ? props : {}, title: mini ? {} : props }
}

// The parts that every kind of card can have (shared/board.ts CardLook).
const colorOf = (c: CardLook) => c.color ? ` c-${c.color}` : ''
// The icons and colours of the usual states, for a badge that an agent wrote with none: the first that matches.
const STATES: [RegExp, string, BoardColor][] = [
  [/\b(paused?|on hold|parked|frozen)\b/i, 'circle-pause', 'gray'],
  [/\b(under attack|at risk|risky|urgent|overdue|late|warning|careful)\b/i, 'triangle-alert', 'red'],
  [/\b(blocked|stuck|fail(s|ed|ing)?|broken|errors?|down)\b/i, 'octagon-alert', 'red'],
  [/\b(cancell?ed|dropped|rejected|closed|skipped|abandoned)\b/i, 'circle-x', 'gray'],
  [/\b(your turn|needs? you|waits? for you|waiting for you|waiting on you|asks?|question)\b/i, 'message-circle-question', 'amber'],
  [/\b(scheduled|booked|planned)\b/i, 'calendar-clock', 'amber'],
  [/\b(waiting|waits|pending|queued|later|soon|next)\b/i, 'hourglass', 'amber'],
  [/\b(discussion|discussing|talking)\b/i, 'messages-square', 'blue'],
  [/\b(review|reviewing|reviewed|reading)\b/i, 'eye', 'purple'],
  [/\b(testing|in test|checking|verifying)\b/i, 'flask-conical', 'purple'],
  [/\b(idea|ideas|thinking|planning|designing|design|proposal|proposed)\b/i, 'lightbulb', 'purple'],
  [/\b(research|researching|exploring|investigating|searching|looking)\b/i, 'search', 'blue'],
  [/\b(shipping|deploying|releasing|launching|publishing|delivering)\b/i, 'truck', 'blue'],
  [/\b(fixing|debugging|repairing)\b/i, 'wrench', 'amber'],
  [/\b(updating|syncing|migrating|moving|retrying)\b/i, 'refresh-cw', 'blue'],
  [/\b(ready|to try)\b/i, 'circle-play', 'green'],
  [/\b(draft|drafting|drafted|writing|editing)\b/i, 'pencil', 'blue'],
  [/\b(live|online|deployed|shipped|launched|released|published)\b/i, 'rocket', 'green'],
  [/\b(sent|submitted|mailed)\b/i, 'mail', 'blue'],
  [/\b(working|building|in progress|in work|started|running|ongoing|active|doing|coding|making)\b/i, 'hammer', 'blue'],
  [/\b(partly|partial|half|almost|mostly)\b/i, 'circle-dot', 'amber'],
  [/\b(done|finished|completed?|fixed|merged|approved|accepted|decided|solved|resolved|passed|works)\b/i, 'circle-check', 'green'],
  [/\b(archived|filed)\b/i, 'archive', 'gray'],
  [/\b(idle|sleeping|optional)\b/i, 'moon', 'gray'],
  [/\bnew\b/i, 'sparkles', 'blue'],
]
const stateOf = (text: string) => {
  const hit = /\b(not|no|never|un(?!der|til)\w+)\b|n't\b/i.test(text) ? undefined : STATES.find(([re]) => re.test(text))
  return hit && { icon: `:lucide-${hit[1]}:`, color: hit[2] }
}
// mini: on a minimized card, only its icon, with its words in the tip: the icon in the badge's text, else
// the one of its state, else the card's own icon. A badge with none of them keeps its words.
function Badge({ card, mini }: { card: CardLook; mini?: boolean }) {
  if (!card.badge) return null
  const state = stateOf(card.badge), icon = mini && (ICON_CODE.exec(card.badge)?.[0] ?? state?.icon ?? (card.icon && `:lucide-${card.icon}:`)), words = icon ? stripIcons(card.badge).trim() : ''
  return <span className={`bi-tag bi-badge${icon ? ' only-icon' : ''}${colorOf({ ...card, color: card.color ?? state?.color })}`} {...(words ? { 'data-tip': words, 'aria-label': words, role: 'img' } : {})}><IconText text={icon || card.badge} /></span>
}
const CardIcon = ({ card }: { card: CardLook }) => card.icon ? <span className={`card-icon${colorOf(card)}`}><WsIcon name={card.icon} size={13} /></span> : null

// The last line of a card. It never wraps: when its parts do not fit, words give way to their icons, in
// steps: Clear, then a document (which may lose the end of its name first), then the category. The words are
// then in the tip (data-short).
const FIT = 3
function Foot({ children }: { children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const f = el.current!
    const cut = (x: Element, min = Infinity) => x.scrollWidth > x.clientWidth + 1 && x.clientWidth < min
    const fit = () => {
      for (let n = 0; n <= FIT; n++) {
        f.dataset.fit = '123'.slice(0, n)
        if (!cut(f) && ![...f.querySelectorAll('.tag-name')].some((x) => cut(x)) && ![...f.querySelectorAll('.bi-files .reply-btn > span')].some((x) => cut(x, 100))) break
      }
      for (const x of f.querySelectorAll<HTMLElement>('[data-short]')) {
        if (f.dataset.fit!.includes(x.dataset.step!)) x.dataset.tip = x.dataset.short
        else delete x.dataset.tip
      }
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(f)
    return () => ro.disconnect()
  })
  return <div ref={el} className="bi-foot">{children}</div>
}

// The documents of a card: a click opens one. Two or more are one button with their number: the
// pointer on it shows their list, and a click keeps the list open.
function Files({ sid, files }: { sid: string; files?: BoardFile[] }) {
  const [hover, setHover] = useState(false)
  const [pinned, setPinned] = useState(false)
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null)
  const many = (files?.length ?? 0) > 1, open = many && (hover || pinned)
  // The list is in the page's body (the board's scroll would clip it): under the button, or over it
  // when there is no room under it, and it ends at the button's right edge.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const el = pop.current, a = btn.current?.getBoundingClientRect()
      if (!el || !a) return
      const w = el.offsetWidth, h = el.offsetHeight, up = a.bottom + 4 + h > innerHeight - 8 && a.top - 4 - h >= 8
      el.style.left = `${Math.max(8, Math.min(a.right - w, innerWidth - w - 8))}px`
      el.style.top = `${up ? a.top - 4 - h : a.bottom + 4}px`
    }
    place()
    addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => { removeEventListener('resize', place); document.removeEventListener('scroll', place, true) }
  }, [open, files])
  useEffect(() => {
    if (!pinned) return
    const down = (e: PointerEvent) => { if (!btn.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setPinned(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPinned(false) }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [pinned])
  if (!files?.length) return null
  const show = (f: BoardFile) => { setHover(false); setPinned(false); openFile(sid, f.path, false, undefined, undefined, isDoc(f.path)) }
  const nameOf = (f: BoardFile) => f.name ? stripIcons(f.name) : f.path.split(/[\\/]/).pop() ?? ''
  const label = (f: BoardFile) => <><FileTypeIcon name={f.path} /><span>{f.name ? <IconText text={f.name} /> : f.path.split(/[\\/]/).pop()}</span></>
  if (!many) return <div className="bi-files"><button className="reply-btn" aria-label={nameOf(files[0])} data-short={nameOf(files[0])} data-step="2" onClick={() => show(files[0])}>{label(files[0])}</button></div>
  // Only a mouse hovers: a tap would leave the list open after a second tap. The list is a child of
  // this box for React, so the pointer in the list is still in the box.
  return (
    <div className="bi-files" onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(true) }} onPointerLeave={() => setHover(false)}>
      <button ref={btn} className={`reply-btn${pinned ? ' on' : ''}`} data-pid="board-files" aria-expanded={open} onClick={() => setPinned(!pinned)}><FileTypeIcon name={files[0].path} /><span>{files.length} files</span></button>
      {open && createPortal(<div ref={pop} className="bi-files-pop">{files.map((f) => <button key={f.path} onClick={() => show(f)}>{label(f)}</button>)}</div>, document.body)}
    </div>
  )
}

// Text of a card, with a reaction button at the left of each of its lines: a paragraph, an item of a list
// (over its bullet), a heading, a row of a table; a text with none of these is one line. It shows beside the
// line under the pointer, and stays where there are reactions. All lines have the number of the whole text
// (part), which a selection has too, and differ by their quote. html: made from markdown.
const LINES = 'li, p, h1, h2, h3, h4, h5, h6, tr, pre'
type TextLine = { quote: string; left: number; mid: number; top: number; bottom: number }
function linesIn(root: HTMLElement, from: DOMRect): TextLine[] {
  const found = [...root.querySelectorAll<HTMLElement>(LINES)].filter((x) => !x.parentElement?.closest('li, pre, tr') || x.tagName === 'LI')
  return (found.length ? found : [root]).flatMap((el): TextLine[] => {
    // A list in an item has lines of its own.
    const own = el.cloneNode(true) as HTMLElement
    if (el.tagName === 'LI') own.querySelectorAll('ul, ol').forEach((x) => x.remove())
    if (el.tagName === 'TR') own.querySelectorAll('td, th').forEach((x) => x.append(' '))
    const quote = (own.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    const range = document.createRange()
    range.selectNodeContents(el)
    const first = [...range.getClientRects()].find((x) => x.height > 0 && x.width > 0), b = el.getBoundingClientRect()
    if (!quote || !first) return []
    const left = el.tagName === 'TR' || el.tagName === 'PRE' ? b.left : first.left
    return [{ quote, left: left - from.left, mid: (el.tagName === 'TR' ? (b.top + b.bottom) / 2 : first.top + first.height / 2) - from.top, top: b.top - from.top, bottom: b.bottom - from.top }]
  })
}
function CardText({ sid, code, part, html, className = '' }: { sid: string; code: string; part: string; html: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null), text = useRef<HTMLDivElement>(null)
  const [lines, setLines] = useState<TextLine[]>([])
  const [near, setNear] = useState(-1)
  useLayoutEffect(() => {
    const el = text.current
    if (!el) return
    const measure = () => {
      const next = linesIn(el, box.current!.getBoundingClientRect())
      setLines((was) => JSON.stringify(was) === JSON.stringify(next) ? was : next)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [html])
  // The smallest line at the pointer's height: an item in a list, not the item around that list.
  const move = (e: React.MouseEvent) => {
    const y = e.clientY - box.current!.getBoundingClientRect().top
    let best = -1
    lines.forEach((l, i) => { if (y >= l.top - 2 && y <= l.bottom + 2 && (best < 0 || l.bottom - l.top < lines[best].bottom - lines[best].top)) best = i })
    setNear(best)
  }
  return (
    <div ref={box} className="card-text" onMouseMove={move} onMouseLeave={() => setNear(-1)}>
      <div ref={text} className={className} {...P(part)} dangerouslySetInnerHTML={{ __html: html }} />
      {lines.map((l, i) => <LineReact key={i} sid={sid} place={{ code, line: lineOf(part), quote: l.quote }} near={near === i} style={{ left: l.left, top: l.mid }} />)}
    </div>
  )
}
const LineReact = ({ sid, place, near, style }: { sid: string; place: Place; near?: boolean; style?: React.CSSProperties }) => (
  <span className={`line-react${near ? ' near' : ''}`} style={style}><ReactButton sid={sid} place={place} mode="marker" className="board-marker" /></span>
)

// The longer text of a card, closed at first.
function Details({ sid, code, id, text }: { sid: string; code: string; id: string; text?: string }) {
  const [open, setOpen] = useState(false)
  if (!text) return null
  return <>
    <button className={`bi-more${open ? ' on' : ''}`} aria-expanded={open} data-pid={`board-details-${id}`} onClick={() => setOpen(!open)}>Details<ChevronIcon size={11} className="chevron" /></button>
    {open && <CardText sid={sid} code={code} part={`${id}:details`} className="bi-body bi-details md" html={renderText(text)} />}
  </>
}

// How far the work of a card is: its line, its count, and how old that is; under them a bar for the count.
function Progress({ sid, id, card }: { sid: string; id: string; card: CardLook }) {
  if (!card.progress) return null
  const { text, at, of, t } = card.progress
  return (
    <div className={`bi-progress${colorOf(card)}`}>
      <div className="bp-line">
        {text && <CardText sid={sid} code={id} part={`${id}:progress`} className="bp-text" html={renderInline(text)} />}
        <span className="bp-meta">{of ? `${at} of ${of} · ` : ''}{ago(t)}</span>
      </div>
      {of ? <div className="bp-bar" role="progressbar" aria-valuenow={at} aria-valuemin={0} aria-valuemax={of}><span style={{ width: `${(at! / of) * 100}%` }} /></div> : null}
    </div>
  )
}

// An item's checklist. A click on a step ticks it, or takes the tick off; it goes with the next message.
// The name of who does a step is at the right.
function Steps({ sid, item }: { sid: string; item: BoardItem }) {
  useStore()
  const ticks = boardDraft(sid, item.id, 'tick')?.ticks ?? []
  return (
    <ul className="bi-steps">
      {item.steps!.map((s) => {
        const t = ticks.find((x) => x.id === s.id && x.text === s.text)
        const done = t ? t.done : !!s.done
        const toggle = () => tickStep(sid, item.id, item.title, { id: s.id, text: s.text, done: !s.done })
        return (
          <li key={s.id} className={`${done ? 'done' : ''}${t ? ' draft' : ''}`} {...P(`${item.id}:step:${s.id}`)}
            onClick={(e) => { if (!(e.target as Element).closest('a, button, code, input') && getSelection()?.isCollapsed !== false) toggle() }}>
            <LineReact sid={sid} place={{ code: item.id, line: lineOf(`${item.id}:step:${s.id}`), quote: plainText(s.text) }} />
            <input type="checkbox" checked={done} onChange={toggle} aria-label={plainText(s.text)} />
            <span className="bs-text" dangerouslySetInnerHTML={{ __html: renderInline(s.text) }} />
            {s.who && <span className="bs-who">{s.who === 'user' ? 'You' : s.who === 'agent' ? 'Agent' : s.who}</span>}
          </li>
        )
      })}
    </ul>
  )
}

// Reactions on the board, as beside a reply in the chat, but with no gutter: the kind icon at the
// start of a card's title (the card's reactions show over it, overlapping each other), and the
// bullet or number of each line of a list (its reactions show in place of the bullet). On hover the
// button shows your last emoji, which a click adds; a press held for a moment, or a drag up, opens
// the row of emoji, with + for more and a comment button. A reaction is a comment with an emoji alone
// on its place (FileNotes.tsx LineDraft, reaction): its item (code), its line and its quote.
type Place = { code: string; line: number; quote: string }
const plainText = (md: string) => stripIcons(md).replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim()

// Only reactions not sent yet show: once they went, the agent acts on them, and the board is fresh.
function reactsOf(sid: string, p: Place) {
  const mine = draftsOf(sid).filter((d): d is LineDraft => d.kind === 'line' && !!d.reaction && d.path === BOARD_PATH && d.code === p.code && d.line === p.line && d.quote === p.quote)
  return { mine, shown: [...new Set(mine.map((d) => d.text.trim()))] }
}

// The card's reactions fit in its corner box, which never grows: one at full size; more,
// smaller, and overlapping so that together they are as wide as one.
const overStyle = (n: number): React.CSSProperties => {
  if (n < 2) return {}
  const size = n === 2 ? 16 : 14, room = 22
  return { '--em': `${size}px`, '--ov': `${-(size - (room - size) / (n - 1))}px` } as React.CSSProperties
}

// mode: icon (the card's kind icon; its reactions over it), stack (its reactions only),
// marker (its reactions, else its idle look: a bullet or a number).
function ReactButton({ sid, place, mode, idle, className = '' }: { sid: string; place: Place; mode: 'icon' | 'stack' | 'marker'; idle?: React.ReactNode; className?: string }) {
  useStore()
  const [row, setRow] = useState(false)
  const [search, setSearch] = useState(false)
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null)
  const { mine, shown } = reactsOf(sid, place)
  const base = { path: BOARD_PATH, rel: 'Board', line: place.line, end: place.line, code: place.code, quote: place.quote, verdict: 'unsure' as const }
  const toggle = (e: string) => {
    setRow(false)
    if (e === '+') { setSearch(true); return }
    setSearch(false)
    if (e === 'comment') { addLine(sid, { ...base, text: '' }); return }
    const same = mine.find((d) => d.text.trim() === e)
    if (same) { removeDraft(sid, same.id); return }
    usedEmoji(e, sid)
    addLine(sid, { ...base, reaction: true, whole: true, text: e })
  }
  // A click does the button's own thing; a press held for 350 ms, or a drag up, opens the row.
  const press = (click: () => void) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const y0 = e.clientY
    let opened = false
    const open = () => { if (!opened) { opened = true; setRow(true) } }
    const timer = setTimeout(open, 350)
    const move = (m: PointerEvent) => { if (y0 - m.clientY > 8) { clearTimeout(timer); open() } }
    const up = () => {
      clearTimeout(timer)
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      if (!opened) click()
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }
  // The row opens above the button, in the page's body (the board's scroll would clip it).
  // Its first emoji sits right over the button's box (for a card, the box in its corner).
  useLayoutEffect(() => {
    const el = pop.current, at = btn.current
    if (!el || !at) return
    const card = mode === 'icon' ? at.closest<HTMLElement>('.board-item') : null
    const cr = card?.getBoundingClientRect()
    const box = cr ? { left: cr.left + 1, top: cr.top + 1, right: cr.left + 29, bottom: cr.top + 29 } : at.getBoundingClientRect()
    const own = el.getBoundingClientRect(), first = el.querySelector('.ack-row button')?.getBoundingClientRect()
    const firstMid = first ? first.left + first.width / 2 - own.left : 20
    const mid = (box.left + box.right) / 2
    el.style.left = `${Math.max(8, Math.min(mid - firstMid, innerWidth - own.width - 8))}px`
    el.style.top = `${box.top - 4 - own.height < 8 ? box.bottom + 4 : box.top - 4 - own.height}px`
  })
  useEffect(() => {
    if (!row) return
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('.ack-pop') && !btn.current?.contains(e.target as Node)) setRow(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setRow(false) }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [row])
  if (mode === 'stack' && !shown.length) return null
  const stack = mode === 'stack' || (mode === 'marker' && shown.length > 0)
  // icon: its reactions go over the icon, at full size, overlapping each other; the text does not move.
  const over = mode === 'icon' && shown.length > 0
  const on = new Set(mine.map((d) => d.text.trim()))
  return <>
    <button ref={btn} className={`board-react ${mode}${stack || over ? ' has' : ''}${mine.length ? ' draft' : ''} ${className}`} aria-label="React"
      onPointerDown={press(() => stack || over ? toggle('comment') : toggle(lastEmoji()))}>
      {stack ? <span className="br-stack">{shown.map((e) => <span key={e} className="em">{e}</span>)}</span> : <>
        <span className="br-idle">{idle}</span>
        {over ? <span className="br-over" style={overStyle(shown.length)}>{shown.map((e) => <span key={e} className="em">{e}</span>)}</span> : <span className="br-last">{lastEmoji()}</span>}
      </>}
    </button>
    {row && createPortal(
      <div className="ack-pop" ref={pop}>
        <div className="ack-row">
          {[...new Set([...on, ...topEmoji(8, sid)])].slice(0, Math.max(8, on.size)).map((e) => <button key={e} className={on.has(e) ? 'on' : ''} onClick={() => toggle(e)}><span>{e}</span></button>)}
          <button className="more-emoji" aria-label="More emoji" onClick={() => toggle('+')}><span><PlusIcon size={17} /></span></button>
          <button className="more-emoji" aria-label="Comment" onClick={() => toggle('comment')}><span><CommentIcon size={17} /></span></button>
        </div>
      </div>, document.body)}
    {search && <EmojiPicker sid={sid} onPick={(e) => toggle(e)} onClose={() => setSearch(false)} />}
  </>
}

// Cards of the same priority, packed tight: as many columns as fit (300px or more each), and each
// card in turn in the shortest column, by the heights the cards had when last drawn.
function Pack({ keys, children, min = 300, gap = 12 }: { keys: string[]; children: React.ReactNode[]; min?: number; gap?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  const [hs, setHs] = useState<Record<string, number>>({})
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Measure each card after each draw; a change draws again with the new heights.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const next: Record<string, number> = {}
    el.querySelectorAll<HTMLElement>('[data-pack]').forEach((c) => { next[c.dataset.pack!] = c.offsetHeight })
    if (Object.keys(next).length !== Object.keys(hs).length || Object.entries(next).some(([k, v]) => Math.abs((hs[k] ?? 0) - v) > 1)) setHs(next)
  })
  const n = Math.max(1, Math.floor((w + gap) / (min + gap)))
  const cols: number[][] = Array.from({ length: n }, () => [])
  const tall = new Array(n).fill(0)
  keys.forEach((k, i) => {
    const c = tall.indexOf(Math.min(...tall))
    cols[c].push(i)
    tall[c] += (hs[k] ?? 100) + gap
  })
  return (
    <div ref={box} className="board-pack" style={{ gap }}>
      {cols.map((list, c) => <div key={c} className="board-pack-col" style={{ gap }}>{list.map((i) => <div key={keys[i]} data-pack={keys[i]}>{children[i]}</div>)}</div>)}
    </div>
  )
}

// The category as a tiny pill: its icon in its colour, and its name. mini: on a minimized card, only the
// icon, with the name in the tip.
function TagPill({ tag, mini }: { tag: string; mini?: boolean }) {
  const known = (BOARD_TAGS as readonly string[]).includes(tag), own = ICON_CODE.exec(tag)?.[0]
  const name = known ? tag[0].toUpperCase() + tag.slice(1) : stripIcons(tag).trim()
  return <span className={`bi-tag${known ? ` t-${tag}` : ''}${mini ? ' only-icon' : ''}`} {...(mini && name ? { 'data-tip': name, 'aria-label': name, role: 'img' } : { 'data-short': name, 'data-step': '3' })}>{own ? <IconText text={own} /> : <Lucide name={known ? tag : 'tag'} size={10} />}{!mini && <span className="tag-name">{own ? name : tag}</span>}</span>
}

// Sends all that is queued, as the chat's Send does, with the same count.
function BoardSend({ sid }: { sid: string }) {
  useStore()
  useKey(composerKey(sid))
  const { n, mail, total } = sendCount(sid)
  if (!total) return null
  return <button className="primary board-send" data-pid="board-send" onClick={() => requestSend(sid)}>{isCommand(composerOf(sid)) ? 'Run' : <><Lucide name="send" size={13} /> Send {total}{!n && (mail === 1 ? ' message' : ' messages')}</>}</button>
}

// A session as its critter alone, a link that shows it; its name is in the tip.
function Critter({ id }: { id: string }) {
  const st = useStore()
  const s = st.sessions.find((x) => x.id === id || localId(x.id) === id)
  if (!s) return null
  return <a className="session-link has-critter bi-critter" href={sessionUrl(s.id, s)} data-session={localId(s.id)} data-tip={s.title}><span className="session-link-critter" style={{ backgroundImage: `url('${critterUrl(s.look)}')` }} /></a>
}

// A port that a task's command or title names, for a link to what it serves.
export function portOf(t: Task): number | null {
  const m = /(?:--port[ =]|PORT=|localhost:|127\.0\.0\.1:|-p )(\d{2,5})\b/.exec(`${t.title} ${t.command}`)
  return m ? Number(m[1]) : null
}

// Live entries: the values at the left, the lists to react to at the right.
function LiveCards({ sid, list }: { sid: string; list: LiveEntry[] }) {
  const values = list.filter((x) => !x.lines?.length), lists = list.filter((x) => x.lines?.length)
  return (
    <div className="bl-split">
      {values.length > 0 && <div className="board-card" data-note-box="">{values.map((x) => <LiveRow key={x.id} sid={sid} x={x} />)}</div>}
      {lists.length > 0 && (
        <div className="board-card" data-note-box="">
          {lists.map((x) => {
            const m = miniOf(sid, `live:${x.id}`, versionOf(x))
            return (
            <div key={x.id} className={`bl-list${m.cls}`} data-item={`live:${x.id}`} data-pid={`board-live-${x.id}`} {...m.card}>
              <div className="bl-list-head" {...P(`live:${x.id}:head`)} {...m.title}>{x.badge && <span className="card-ctl"><Badge card={x} mini={m.mini} /></span>}<CardIcon card={x} /><IconText text={x.label} />{x.value && <span className="muted"> · <IconText text={x.value} /></span>}{x.session && <Critter id={x.session} />}</div>
              {!m.mini && <>
              {x.note && <CardText sid={sid} code={`live:${x.id}`} part={`live:${x.id}:note`} className="bl-note" html={renderInline(x.note)} />}
              <ul className="bl-lines">{x.lines!.map((l, i) => <ListLine key={i} sid={sid} code={`live:${x.id}`} part={`live:${x.id}:${lineText(l)}`} text={lineText(l)} marker="•" detail={typeof l === 'string' ? undefined : l} />)}</ul>
              <Progress sid={sid} id={`live:${x.id}`} card={x} />
              <Details sid={sid} code={`live:${x.id}`} id={`live:${x.id}`} text={x.details} />
              {x.files?.length ? <Foot><span className="grow" /><Files sid={sid} files={x.files} /></Foot> : null}
              </>}
            </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// You can test now: its entries, and the tasks that run now. A value in inline code, or a value with no link, copies on a click.
function Live({ sid }: { sid: string }) {
  const b = useStore().boards[sid]
  return b ? <LiveCards sid={sid} list={b.live.filter((x) => sectionOfLive(b, x) === 'live')} /> : null
}

function LiveRow({ sid, x }: { sid: string; x: LiveEntry }) {
  const web = !!x.url && /^https?:/.test(x.url)
  // A value with no link and no inline code is one block to copy.
  const plain = !x.url && !/`/.test(x.value)
  const m = miniOf(sid, `live:${x.id}`, versionOf(x))
  return (
    <div className={`bl-row${m.cls}`} data-item={`live:${x.id}`} data-pid={`board-live-${x.id}`} {...P(`live:${x.id}`)} {...m.card}>
      <div className="bl-label" {...m.title}>{x.badge && <span className="card-ctl"><Badge card={x} mini={m.mini} /></span>}<CardIcon card={x} /><IconText text={x.label} /></div>
      {!m.mini && <div>
        {web ? <a className="bl-value" href={x.url} target="_blank" rel="noopener"><IconText text={x.value} /></a>
          : x.url ? <ChromeLink url={x.url} text={x.value} />
          : <span className={`bl-value${plain ? ' copyable' : ''}`} {...(plain ? { 'data-copy': stripIcons(x.value) } : {})} dangerouslySetInnerHTML={{ __html: renderInline(x.value) }} />}
        {x.session && <Critter id={x.session} />}
        {x.note && <CardText sid={sid} code={`live:${x.id}`} part={`live:${x.id}:note`} className="bl-note" html={renderInline(x.note)} />}
        <Progress sid={sid} id={`live:${x.id}`} card={x} />
        <Details sid={sid} code={`live:${x.id}`} id={`live:${x.id}`} text={x.details} />
              {x.files?.length ? <Foot><span className="grow" /><Files sid={sid} files={x.files} /></Foot> : null}
      </div>}
    </div>
  )
}

// A chrome:// page: a page cannot open one, so Codinger opens it in Chrome (server/index.ts open-url).
// Where it cannot (not a Mac, a remote page), a click copies the address.
function ChromeLink({ url, text }: { url: string; text: string }) {
  const [note, setNote] = useState('')
  const go = async () => {
    try { await api('/api/open-url', 'POST', { url }); setNote('Opened in Chrome') }
    catch { await navigator.clipboard.writeText(url).catch(() => {}); setNote('Copied: paste it in the address bar') }
    setTimeout(() => setNote(''), 2500)
  }
  return <><button className="link bl-value" onClick={() => void go()}><IconText text={text} /></button>{note && <span className="muted bl-flash"> {note}</span>}</>
}

// What a session in In work does now, as small as a tag; on a minimized card, only its icon.
const WORK_STATUS: Record<string, [string, string]> = {
  archived: ['archived', 'archive'], working: ['working', 'hammer'], asking: ['your turn', 'message-circle-question'], permission: ['permission', 'lock-keyhole'], idle: ['idle', 'moon'],
}
function WorkStatus({ s, mini }: { s: { archived?: boolean; status: string }; mini?: boolean }) {
  const key = s.archived ? 'archived' : s.status in WORK_STATUS ? s.status : 'idle', [words, icon] = WORK_STATUS[key]
  return <span className={`bi-tag bi-badge bw-status st-${key}${mini ? ' only-icon' : ''}`} {...(mini ? { 'data-tip': words[0].toUpperCase() + words.slice(1), 'aria-label': words, role: 'img' } : {})}><IconText text={mini ? `:lucide-${icon}:` : words} /></span>
}

// A row has one of the two: the status when the session needs you or is archived, or when it works
// again after its badge said that it was done; else the badge that the agent wrote.
const statusFirst = (s: { archived?: boolean; status: string }, w: CardLook) => !w.badge || !!s.archived || s.status === 'asking' || s.status === 'permission'
  || (s.status === 'working' && stateOf(w.badge)?.icon === ':lucide-circle-check:')

// In work: one card for each session, one column. A crossed-off step has its check at the right.
function Work({ sid, ids }: { sid: string; ids: string[] }) {
  const st = useStore()
  const b = st.boards[sid]
  if (!b) return null
  // This session first, then its children in the order they came.
  const rows = Object.entries(b.work).filter(([id]) => ids.includes(id)).sort(([a, x], [c, y]) => (a === sid ? -1 : c === sid ? 1 : x.t - y.t))
  return (
    <Pack keys={rows.map(([id]) => id)} min={340}>
      {rows.map(([id, w]) => {
        const s = st.sessions.find((x) => x.id === id || localId(x.id) === id)
        const steps = stepsOf(w)
        const m = miniOf(sid, `work:${id}`, w.t)
        return (
          <div key={id} className={`board-card bw-row${m.cls}`} data-pid={`board-work-${id}`} data-item={`work:${id}`} data-note-box="" {...m.card}>
            <div className="bw-who" {...m.title}><span dangerouslySetInnerHTML={{ __html: session(id) }} /><span className="grow" /><span className="card-ctl">{s && statusFirst(s, w) ? <WorkStatus s={s} mini={m.mini} /> : <Badge card={w} mini={m.mini} />}{id !== sid && s?.archived && (minisOf(sid)[goneKey(id)] === w.t
              ? <button className="icon-btn bi-hide" aria-label="Put it back on the board" data-tip="Put it back on the board" data-pid={`board-back-work-${id}`} onClick={() => setMini(sid, goneKey(id), null)}><UndoIcon size={13} /></button>
              : <button className="icon-btn bi-hide" aria-label="Dismiss" data-pid={`board-hide-work-${id}`} onClick={() => setMini(sid, goneKey(id), w.t)}><XIcon size={13} /></button>)}</span></div>
            {!m.mini && <>
            {(w.now || w.icon) && <div className="bw-now"><CardIcon card={w} /><CardText sid={sid} code={`work:${id}`} part={`work:${id}:now:${w.now}`} html={renderInline(w.now)} /></div>}
            <Progress sid={sid} id={`work:${id}`} card={w} />
            <Details sid={sid} code={`work:${id}`} id={`work:${id}`} text={w.details} />
            {steps.length > 0 && (
              <ol className="bw-next">
                {steps.map((n, i) => (
                  <ListLine key={i} sid={sid} code={`work:${id}`} part={`work:${id}:step:${n.text}`} text={n.text} marker={`${i + 1}.`} className={n.done ? 'done' : ''}
                    after={n.done ? <Lucide name="ack" size={13} className="bw-check" /> : null} />
                ))}
              </ol>
            )}
            <Foot><span className="bi-time" data-tip={`Updated ${timeAgo(w.t)}`}>{ago(w.t)}</span><span className="grow" /><Files sid={sid} files={w.files} /></Foot>
            </>}
          </div>
        )
      })}
    </Pack>
  )
}

// A line of a list whose bullet or number is its reaction button (ReactButton, marker).
// A line with details (LiveLine) has an info icon after its text: the details show while the pointer is on
// the icon or on them, not on the line, which stays easy to read. A click on the icon keeps them open
// until a click elsewhere.
function ListLine({ sid, code, part, text, marker, className = '', after, detail }: { sid: string; code: string; part: string; text: string; marker: string; className?: string; after?: React.ReactNode; detail?: { note?: string; url?: string; image?: string } }) {
  const [pinned, setPinned] = useState(false)
  const li = useRef<HTMLLIElement>(null)
  // The details go right over the icon, so that the next lines stay in view, and centred on it, inside the
  // width of the line; under it when there is no room below the board's header.
  const [at, setAt] = useState<React.CSSProperties>()
  const place = () => {
    const l = li.current, i = l?.querySelector('.bl-info')
    if (!l || !i) return
    const a = l.getBoundingClientRect(), b = i.getBoundingClientRect(), width = Math.min(380, a.width)
    const tip = l.querySelector<HTMLElement>('.bl-detail')!
    Object.assign(tip.style, { display: 'block', visibility: 'hidden', width: `${width}px` })
    const h = tip.offsetHeight
    Object.assign(tip.style, { display: '', visibility: '' })
    const over = b.top - 2 - h >= (l.closest('.board')?.querySelector('.board-top')?.getBoundingClientRect().bottom ?? 0)
    setAt({ width, left: Math.max(0, Math.min((b.left + b.right - width) / 2 - a.left, a.width - width)), ...(over ? { bottom: a.bottom - b.top + 2 } : { top: b.bottom - a.top + 2 }) })
  }
  useEffect(() => {
    if (!pinned) return
    const away = (e: PointerEvent) => { if (!li.current?.querySelector('.bl-tip')?.contains(e.target as Node)) setPinned(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPinned(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key) }
  }, [pinned])
  return (
    <li ref={li} className={`board-li ${className}`} {...P(part)}>
      <ReactButton sid={sid} place={{ code, line: lineOf(part), quote: plainText(text) }} mode="marker" className="board-marker" idle={marker} />
      <span className="bw-step" dangerouslySetInnerHTML={{ __html: renderInline(text) }} />{after}
      {detail && <span className={`bl-tip${pinned ? ' pinned' : ''}`} onPointerEnter={place}>
        <button className="bl-info" aria-label="Details" aria-expanded={pinned} onClick={() => { place(); setPinned(!pinned) }}><Lucide name="info" size={12} /></button>
        <div className="bl-detail" data-note-box="" style={at}>
          {detail.note && <div className="md" dangerouslySetInnerHTML={{ __html: renderText(detail.note) }} />}
          {detail.url && (/^https?:/.test(detail.url) ? <a href={detail.url} target="_blank" rel="noopener">{detail.url}</a> : <ChromeLink url={detail.url} text={detail.url} />)}
          {detail.image && <img src={media(detail.image)} alt="" loading="lazy" />}
        </div>
      </span>}
    </li>
  )
}

// The user's message with a reply, in the transcript: it shows the conversation, then that message.
function showMessage(sid: string, seq: string) {
  setPanel(sid, { wide: false })
  changed()
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`.user-wrap[data-seq="${CSS.escape(seq)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
  })
}

function Filed({ sid, filed, hidden }: { sid: string; filed: FiledItem[]; hidden: BoardItem[] }) {
  return (
    <Pack keys={[...hidden.map((i) => i.id), ...filed.map((f, k) => `${f.id}-${f.t}-${k}`)]}>
      {[...hidden.map((i) => (
        <div className="board-card bf-row hidden-item">
          <div className="bf-title"><IconText text={i.title} /></div>
          <div className="muted">You hid it. The agent files or removes it.</div>
        </div>
      )), ...filed.map((f) => {
        const m = miniOf(sid, `filed:${f.id}:${f.t}`, versionOf(f))
        return (
        <div className={`board-card bf-row${m.cls}`} data-pid={`board-filed-${f.id}`} data-item={f.id} data-note-box="" {...m.card}>
          <div className="bi-head">
            <div className="bf-title" {...P(`filed:${f.id}:${f.t}`)} {...m.title}><CardIcon card={f} /><IconText text={f.title} /></div>
            {(f.badge || (m.mini && f.tag)) && <span className="card-ctl">{m.mini && f.tag && <TagPill tag={f.tag} mini />}<Badge card={f} mini={m.mini} /></span>}
          </div>
          {!m.mini && <>
          {f.result && <CardText sid={sid} code={f.id} part={`filed:${f.id}:${f.t}:result`} className="bf-result" html={renderInline(f.result)} />}
          <Details sid={sid} code={f.id} id={`filed:${f.id}:${f.t}`} text={[f.body, f.details].filter(Boolean).join('\n\n')} />
          {f.quote && <div className="bf-quote">You: {f.quote}</div>}
          {f.source && (/^\d+$/.test(f.source)
            ? <button className="link bf-source" onClick={() => showMessage(sid, f.source!)}>Show your reply in the chat</button>
            : <div className="bf-source muted" dangerouslySetInnerHTML={{ __html: renderInline(/^session:/.test(f.source) ? `[](${f.source})` : `\`${f.source}\``) }} />)}
          <Foot>
            {f.tag && <TagPill tag={f.tag} />}
            <span className="bi-time">{new Date(f.t).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
            <span className="grow" />
            <Files sid={sid} files={f.files} />
          </Foot>
          </>}
        </div>
        )
      })]}
    </Pack>
  )
}

// The tab's count: the items of Needs you that are new since the user last saw the board, or that
// block work (then red). Acknowledged, answered, hidden, and drafted items do not count.
export function BoardCount({ sid }: { sid: string }) {
  const st = useStore()
  useEffect(() => loadBoard(sid), [sid])
  const b = st.boards[sid]
  if (!b) return null
  const seen = seenAt(sid)
  const open = b.items.filter((i) => !i.hidden && !i.ack && !i.later && i.kind !== 'todo' && !answered(i) && !boardDraft(sid, i.id))
  const block = open.filter(blocking).length
  const n = open.filter((i) => blocking(i) || i.changed > seen).length
  return n > 0 ? <span className={`count board-count${block ? ' blocks' : ''}`}>{n}</span> : null
}
