// Comments and reactions on a file in the Files tab, as in the chat: a selection opens a comment on it,
// a gutter at the left of the text adds reactions to a passage, the passages are highlighted, and the
// cards float beside the text (FileMargin.tsx). They go to the agent with your next message (a review
// part: shared/review.ts LineComment, with the passage as its quote). The text marks its passages with
// data-line and data-end (the lines in the file; data-old: lines a change removed, by their number
// before it): the markdown document (MdDoc.tsx), its changes and the code with line numbers (FileView.tsx).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { LineComment } from '../../../shared/review.ts'
import { keepPicked, setHighlights } from '../anchoring.ts'
import { addLine, linesOf } from '../review.ts'
import { draftsOf, removeDraft, sentEventsOf, type LineDraft } from '../store.ts'
import { lastEmoji, topEmoji, usedEmoji } from '../emoji.ts'
import { EmojiPicker } from './EmojiPicker.tsx'
import { CommentIcon, PlusIcon, XIcon } from './Icons.tsx'
import { FileMargin, type SentLine } from './FileMargin.tsx'

// The range of the quote in els: the words in order, with any space between them (a selection
// across blocks has a newline where the text has none). Its first 60 words only.
export function findQuote(els: HTMLElement[], quote: string): Range | null {
  const words = quote.trim().split(/\s+/).filter(Boolean).slice(0, 60)
  if (!words.length) return null
  const nodes: Text[] = []
  for (const el of els) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    // Not the numbers of lines of code, nor the gutter and the cards.
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement?.closest('.fb-n, .fb-gutter, .fb-margin')) nodes.push(n as Text)
  }
  let all = ''
  const starts = nodes.map((n) => { const s = all.length; all += n.data; return s })
  const m = new RegExp(words.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')).exec(all)
  if (!m) return null
  const at = (o: number, end: boolean): [Text, number] => {
    let i = nodes.length - 1
    while (i > 0 && (end ? starts[i] >= o : starts[i] > o)) i--
    return [nodes[i], o - starts[i]]
  }
  const r = document.createRange()
  r.setStart(...at(m.index, false))
  r.setEnd(...at(m.index + m[0].length, true))
  return r
}

// The comments on a file that went to the agent in this session's messages, each with an id for its card.
export function sentOn(sid: string, path: string): SentLine[] {
  const out: SentLine[] = []
  for (const e of sentEventsOf(sid)) if (e.t === 'user') e.parts.forEach((p, i) => {
    if (p.kind === 'review') p.comments.forEach((c, j) => { if (c.path === path) out.push({ ...c, id: `sent:${e.seq}:${i}:${j}` }) })
  })
  return out
}

type Props = {
  sid: string; path: string; rel: string; group?: string
  root: React.RefObject<HTMLElement | null>     // holds the passages; the gutter is at its left, in its left padding
  box: React.RefObject<HTMLElement | null>      // FileMargin's box and column
  column: React.RefObject<HTMLElement | null>
  unit: string                                  // a selector for the parts of the text in order, each with its lines
  gutter: boolean                               // cards beside the text when there is room
  deps: unknown                                 // changes when the text renders anew
  // false: no gutter of reactions (the Board, which has its own); a reaction on words keeps its
  // highlight, and a click on it opens a comment there, with the reaction in its row. Comments that
  // went do not show, and a card shows only after a click on its passage.
  reactions?: boolean
}

// The id of what a passage is on (the Board's item: its closest [data-item]), for the comment's code.
const itemOf = (el: Element | null | undefined) => el?.closest<HTMLElement>('[data-item]')?.dataset.item ?? ''

export function FileNotes({ sid, path, rel, group, root, box, column, unit, gutter, deps, reactions = true }: Props) {
  const all = linesOf(sid, path)
  const notes = all.filter((d) => !d.reaction)
  const sent = reactions ? sentOn(sid, path) : []
  // With no gutter (reactions false), a reaction keeps its passage highlighted, and its card shows its emoji.
  const reacted = reactions ? [] : all.filter((d) => d.reaction && !d.whole).map(({ id, kind: _, createdAt: __, ...c }) => ({ ...c, id: `react:${id}` }))
  // The parts of the text with lines from a to b (on the same side of a change).
  const units = (a: number, b: number, old?: boolean) => [...root.current?.querySelectorAll<HTMLElement>(unit) ?? []]
    .filter((x) => Number(x.dataset.end) >= a && Number(x.dataset.line) <= b && !!x.dataset.old === !!old)
  // The passage of a comment: its quote in its lines, or the whole lines.
  const rangesOf = (c: LineComment): Range[] => {
    const els = units(c.line, c.end, c.old)
    const q = c.quote ? findQuote(els, c.quote) : null
    if (q) return [q]
    if (!els.length) return []
    const r = document.createRange()
    r.setStartBefore(els[0].firstChild ?? els[0])
    r.setEndAfter(els.at(-1)!.lastChild ?? els.at(-1)!)
    return [r]
  }

  // The passage of each comment in yellow, as in the chat: darker for one not sent yet. A comment
  // on whole lines (from their numbers) has its lines marked instead; a reaction has none.
  const key = JSON.stringify([notes.map((d) => [d.id, d.line, d.end, d.quote]), reacted.map((d) => [d.id, d.quote]), sent.map((c) => [c.line, c.end, c.quote, c.reaction])])
  useEffect(() => {
    const keys: string[] = []
    const mark = (k: string, kind: string, c: LineComment) => {
      const r = c.quote ? findQuote(units(c.line, c.end, c.old), c.quote) : null
      if (r) { keys.push(k); setHighlights(k, kind, [r]) }
    }
    for (const d of notes) mark(`fbnote:${d.id}`, 'draft', d)
    for (const d of reacted) mark(`fbnote:${d.id}`, 'draft', d)
    for (const c of sent) if (!c.reaction || (!reactions && !c.whole)) mark(`fbnote:${c.id}`, 'sent', c)
    return () => { for (const k of keys) setHighlights(k, 'draft', []) }
  }, [key, deps])

  // With no gutter, a click on the highlight of a reaction opens a comment at its place: the card's
  // row of emoji shows the reaction, to take it off or add words.
  useEffect(() => {
    const el = root.current
    if (reactions || !el) return
    const click = (e: MouseEvent) => {
      if (!getSelection()?.isCollapsed || (e.target as Element).closest('.note-card, a, button')) return
      const r = all.find((d) => d.reaction && !d.whole && rangesOf(d).some((x) => [...x.getClientRects()].some((b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom)))
      if (!r || notes.some((d) => d.line === r.line && d.quote === r.quote)) return
      const { id: _, kind: __, createdAt: ___, reaction: ____, ...place } = r
      addLine(sid, { ...place, text: '' })
    }
    el.addEventListener('click', click)
    return () => el.removeEventListener('click', click)
  })

  // A selection in the text starts a comment on it.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const elOf = (n: Node) => n instanceof Element ? n : n.parentElement
    const comment = () => {
      const sel = getSelection()
      if (!sel?.rangeCount || sel.isCollapsed) return
      const r = sel.getRangeAt(0)
      if (!el.contains(r.commonAncestorContainer) || elOf(r.commonAncestorContainer)?.closest('.note-card, .fb-margin')) return
      const a = elOf(r.startContainer)?.closest<HTMLElement>('[data-line]'), b = elOf(r.endContainer)?.closest<HTMLElement>('[data-line]')
      // In code, the passage is the code of its lines, without their numbers.
      let text = sel.toString()
      if (el.querySelector('.fb-n')) {
        const f = r.cloneContents()
        f.querySelectorAll('.fb-n').forEach((n) => n.remove())
        const rows = f.querySelectorAll('.fb-c')
        text = rows.length ? [...rows].map((x) => x.textContent).join('\n') : f.textContent ?? ''
      }
      const quote = text.trim().replace(/\n{3,}/g, '\n\n')
      if (!a || !b || !el.contains(a) || !el.contains(b) || !quote) return
      // A passage across both sides of a change goes by the lines after it.
      const old = !!a.dataset.old && !!b.dataset.old
      const ends = [a, b].filter((x) => !!x.dataset.old === old)
      sel.removeAllRanges()
      const id = addLine(sid, { group, path, rel, line: Math.min(...ends.map((x) => Number(x.dataset.line))), end: Math.max(...ends.map((x) => Number(x.dataset.end))), ...(old ? { old } : {}), code: itemOf(a), quote, verdict: 'unsure', text: '' })
      keepPicked(id, r)
    }
    const up = () => setTimeout(comment, 0)
    // On a touch screen the selection settles after the last move of its handles.
    const touch = matchMedia('(pointer: coarse)')
    let wait = 0, down = 0
    const fingers = (e: TouchEvent) => { down = e.touches.length; settle() }
    const settle = () => { clearTimeout(wait); if (touch.matches && !down) wait = window.setTimeout(comment, 500) }
    el.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', settle)
    for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.addEventListener(t, fingers, { passive: true })
    return () => {
      clearTimeout(wait)
      el.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', settle)
      for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.removeEventListener(t, fingers)
    }
  }, [sid, path, rel, group, deps])

  return <>
    {reactions && <Gutter sid={sid} doc={root} path={path} rel={rel} group={group} drafts={all.filter((d) => d.reaction)} sent={sent.filter((c) => c.reaction)} deps={deps} />}
    <FileMargin sid={sid} box={box} column={column} drafts={notes} sent={sent.filter((c) => !c.reaction)} rangesOf={rangesOf} gutter={gutter} hover={reactions} />
  </>
}

// What the gutter reacts to: an element with lines (data-line) that holds no smaller one: a paragraph, an
// item of a list, a row of a table, a line of code.
type Target = { el: HTMLElement; line: number; end: number; old?: boolean; top: number }
const quoteOf = (el: HTMLElement) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300)

// The gutter at the left of the text, as beside a reply in the chat: the reactions to each passage,
// and, beside the passage under the pointer, a button. A click on it adds your last emoji (on a
// passage with reactions: opens a comment on it); a press held for a moment, or a drag, opens the
// row of emoji, with + for more and a comment button.
function Gutter({ sid, doc, path, rel, group, drafts, sent, deps }: {
  sid: string; doc: React.RefObject<HTMLElement | null>; path: string; rel: string; group?: string
  drafts: LineDraft[]; sent: LineComment[]; deps: unknown
}) {
  const [target, setTarget] = useState<Target | null>(null)
  const [row, setRow] = useState<Target | null>(null)       // the passage whose row of emoji is open
  const [search, setSearch] = useState<Target | null>(null)
  const [tops, setTops] = useState<Map<string, number>>(new Map())
  // The gutter's place: at the left edge of the text (inside its left padding), wherever its own box is.
  const gut = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: 0, top: 0 })
  // top: the middle of its first line, from the top of the document.
  // A table row has no padding of its own, and its cells centre their text in the row: so its first
  // line is the middle of the first line of text in its first cell.
  const targetOf = (el: HTMLElement): Target => {
    const d = doc.current!.getBoundingClientRect()
    const cell = el instanceof HTMLTableRowElement ? el.cells[0] : undefined
    if (cell) {
      const r = document.createRange()
      r.selectNodeContents(cell)
      const first = [...r.getClientRects()].find((x) => x.height > 0)
      const b = cell.getBoundingClientRect()
      const mid = first ? (first.top + first.bottom) / 2 : b.top + b.height / 2
      return { el, line: Number(el.dataset.line), end: Number(el.dataset.end), ...(el.dataset.old ? { old: true } : {}), top: mid - d.top }
    }
    const inner = (el.classList.contains('fb-blk') || el.classList.contains('fb-mchunk')) && el.firstElementChild instanceof HTMLElement ? el.firstElementChild : el
    const b = inner.getBoundingClientRect(), cs = getComputedStyle(inner)
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5
    return { el, line: Number(el.dataset.line), end: Number(el.dataset.end), ...(el.dataset.old ? { old: true } : {}), top: b.top - d.top + parseFloat(cs.paddingTop || '0') + lh / 2 }
  }
  // A list is not one passage: each of its items is; nor is a table: each of its rows is. A passage in a
  // folded section of a document (MdDoc.tsx) has no box, and no gutter.
  const targets = () => [...doc.current?.querySelectorAll<HTMLElement>('[data-line]') ?? []].filter((x) => !x.querySelector('[data-line]') && x.getClientRects().length > 0)

  // Where each passage with reactions is, again after each change of the layout.
  const key = (line: number, end: number, old?: boolean) => `${old ? 'o' : ''}${line}-${end}`
  const marked = new Map<string, { line: number; end: number; emoji: string[]; draft: boolean }>()
  for (const c of [...sent, ...drafts]) {
    const k = key(c.line, c.end, c.old)
    const m = marked.get(k) ?? { line: c.line, end: c.end, emoji: [], draft: false }
    if (!m.emoji.includes(c.text.trim())) m.emoji.push(c.text.trim())
    if ('id' in c) m.draft = true
    marked.set(k, m)
  }
  const sig = [...marked.keys()].join(',')
  const keyOf = (x: HTMLElement) => key(Number(x.dataset.line), Number(x.dataset.end), !!x.dataset.old)
  useLayoutEffect(() => {
    const root = doc.current
    if (!root) return
    const place = () => {
      const box = gut.current?.offsetParent
      if (box) {
        const a = root.getBoundingClientRect(), b = box.getBoundingClientRect()
        const next = { left: a.left - b.left + parseFloat(getComputedStyle(root).paddingLeft), top: a.top - b.top }
        setAt((o) => o.left === next.left && o.top === next.top ? o : next)
      }
      const t = new Map<string, number>()
      for (const x of targets()) { const k = keyOf(x); if (marked.has(k)) t.set(k, targetOf(x).top) }
      setTops(t)
    }
    place()
    // The text can move without a change of its size: a centred column of fixed width moves when the
    // pane gets wider or narrower, or when the outline shows or hides. So the gutter's box is observed too.
    const ro = new ResizeObserver(place)
    ro.observe(root)
    const box = gut.current?.offsetParent
    if (box) ro.observe(box)
    if (root.parentElement && root.parentElement !== box) ro.observe(root.parentElement)
    return () => ro.disconnect()
  }, [sig, deps])

  // From the press on, so that nothing else takes the target before the row is open.
  const pressing = useRef(false)
  // The passage under the pointer: the smallest whose first line is level with it.
  useEffect(() => {
    const root = doc.current, wrap = root?.closest<HTMLElement>('.fb-content') ?? root?.parentElement
    if (!root || !wrap) return
    const level = (x: number, y: number, at: EventTarget | null) => {
      if (row || search || pressing.current || (at as Element | null)?.closest?.('.rail-row')) return
      const r = root.getBoundingClientRect()
      if (x < r.left - 48 || x > r.right || (at as Element | null)?.closest?.('.note-card')) { setTarget(null); return }
      let best: HTMLElement | null = null, h = Infinity
      for (const el of targets()) {
        const b = el.getBoundingClientRect()
        if (y >= b.top - 4 && y <= b.bottom + 4 && b.height < h) { best = el; h = b.height }
      }
      setTarget((t) => best ? (t?.el === best ? t : targetOf(best)) : null)
    }
    const move = (e: MouseEvent) => level(e.clientX, e.clientY, e.target)
    // On a touch screen the button shows as the finger goes down, as in the chat, so a passage you
    // scroll into view has it already.
    const touch = (e: TouchEvent) => { if (e.touches.length === 1) level(e.touches[0].clientX, e.touches[0].clientY, e.target) }
    const leave = () => { if (!row && !search && !pressing.current) setTarget(null) }
    wrap.addEventListener('mousemove', move)
    wrap.addEventListener('touchstart', touch, { passive: true })
    wrap.addEventListener('mouseleave', leave)
    return () => { wrap.removeEventListener('mousemove', move); wrap.removeEventListener('touchstart', touch); wrap.removeEventListener('mouseleave', leave) }
  }, [row, search, deps])

  // A finger makes no hover, so on a touch screen the button never showed. A press where the button
  // will be (left of the text, level with the first line of a passage) shows it and works as a
  // press on it at once, as in the chat (AssistantMessage.tsx): a tap adds your last emoji, or on a
  // passage with reactions opens a comment; a hold or a drag up opens the row. Not within 12px of
  // the screen's left edge, where a swipe opens the sessions (main.tsx); the button starts at 14px.
  const pressAt = useRef<(t: Target, e: PointerEvent) => void>(() => {})
  pressAt.current = (t, e) => press(t, () => marked.has(keyOf(t.el)) ? comment(t) : toggle(lastEmoji(), t))(e as unknown as React.PointerEvent)
  useEffect(() => {
    const root = doc.current, wrap = root?.closest<HTMLElement>('.fb-content') ?? root?.parentElement
    if (!root || !wrap) return
    const skip = (at: EventTarget | null) => !!(at as Element | null)?.closest?.('.rail-row, .ack-pop, button, a, input, textarea, .note-card')
    const hit = (x: number, y: number): Target | null => {
      const r = root.getBoundingClientRect(), left = r.left + parseFloat(getComputedStyle(root).paddingLeft)
      if (x < Math.max(12, left - 44) || x > left - 2) return null
      let best: Target | null = null, h = Infinity
      for (const el of targets()) {
        const b = el.getBoundingClientRect()
        if (y < b.top - 14 || y > b.top + 40 || b.height >= h) continue
        const t = targetOf(el)
        if (Math.abs(y - r.top - t.top) <= 14) { best = t; h = b.height }
      }
      return best
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || row || search || pressing.current || skip(e.target)) return
      const t = hit(e.clientX, e.clientY)
      if (!t) return
      flushSync(() => setTarget(t))
      pressAt.current(t, e)
    }
    // No scroll from there, as from the button itself.
    const hold = (e: TouchEvent) => { if (e.touches.length === 1 && !skip(e.target) && hit(e.touches[0].clientX, e.touches[0].clientY)) e.preventDefault() }
    wrap.addEventListener('pointerdown', down)
    wrap.addEventListener('touchstart', hold, { passive: false })
    return () => { wrap.removeEventListener('pointerdown', down); wrap.removeEventListener('touchstart', hold) }
  }, [row, search, deps])

  const mine = (t: { line: number; end: number; old?: boolean }) => draftsOf(sid).filter((d): d is LineDraft => d.kind === 'line' && !!d.reaction && d.path === path && d.line === t.line && d.end === t.end && !!d.old === !!t.old)
  const toggle = (emoji: string, t: Target) => {
    setRow(null)
    if (emoji === '+') { setSearch(t); return }
    setSearch(null)
    if (emoji === 'comment') return comment(t)
    const had = mine(t)
    if (emoji === 'remove') { for (const d of had) removeDraft(sid, d.id); return }
    const same = had.find((d) => d.text.trim() === emoji)
    if (same) { removeDraft(sid, same.id); return }
    usedEmoji(emoji, sid)
    addLine(sid, { group, path, rel, line: t.line, end: t.end, ...(t.old ? { old: true } : {}), code: '', quote: quoteOf(t.el), reaction: true, verdict: 'unsure', text: emoji })
  }
  const comment = (t: Target) => addLine(sid, { group, path, rel, line: t.line, end: t.end, ...(t.old ? { old: true } : {}), code: '', quote: quoteOf(t.el), verdict: 'unsure', text: '' })
  // A click does the button's own thing; a press held for 200 ms, or a drag up, opens the row, as in the chat.
  const press = (t: Target, click: () => void) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    pressing.current = true
    const y0 = e.clientY
    let opened = false
    const open = () => { if (!opened) { opened = true; setRow(t) } }
    const timer = setTimeout(open, 200)
    const move = (m: PointerEvent) => { if (y0 - m.clientY > 4) { clearTimeout(timer); open() } }
    const up = (u: PointerEvent) => {
      clearTimeout(timer)
      pressing.current = false
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      document.removeEventListener('pointercancel', up)
      if (u.type === 'pointercancel') return
      if (!opened) return click()
      // A press, a drag to an emoji of the row, and a release there picks it, as in the chat
      // (AssistantMessage.tsx). The press and the release are on different elements, so the browser
      // sends a click to an element around both: it must not reach the text.
      const eat = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault() }
      window.addEventListener('click', eat, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', eat, true), 300)
      const over = (document.elementFromPoint(u.clientX, u.clientY) as Element | null)?.closest<HTMLElement>('[data-emoji]')
      if (over) toggle(over.dataset.emoji!, t)
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
    document.addEventListener('pointercancel', up)
  }

  // The row of emoji opens above its button, in the page's body (the file's scroll would clip it).
  const pop = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    const el = pop.current, at = btn.current
    if (!el || !at) return
    const a = at.getBoundingClientRect(), own = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(a.left - 6, innerWidth - own.width - 8))}px`
    el.style.top = `${a.top - 4 - own.height < 8 ? a.bottom + 4 : a.top - 4 - own.height}px`
  })
  useEffect(() => {
    if (!row) return
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('.ack-pop, .fb-gutter')) setRow(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setRow(null) }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [row])

  const popFor = (t: Target) => {
    const on = new Set(mine(t).map((d) => d.text.trim()))
    return createPortal(
      <div className="ack-pop" ref={pop}>
        {on.size > 0 && <button className="ack-clear" data-emoji="remove" aria-label="Remove your reactions" onClick={() => toggle('remove', t)}><XIcon size={14} /></button>}
        <div className="ack-row">
          {[...new Set([...on, ...topEmoji(8, sid)])].slice(0, Math.max(8, on.size)).map((e) => <button key={e} data-emoji={e} className={on.has(e) ? 'on' : ''} onClick={() => toggle(e, t)}><span className="em">{e}</span></button>)}
          <button className="more-emoji" data-emoji="+" aria-label="More emoji" onClick={() => toggle('+', t)}><span><PlusIcon size={17} /></span></button>
          <button className="more-emoji" data-emoji="comment" aria-label="Comment" onClick={() => toggle('comment', t)}><span><CommentIcon size={17} /></span></button>
        </div>
      </div>, document.body)
  }
  const hereKey = target && key(target.line, target.end, target.old)
  // The picker goes in the row of its passage, so that it opens beside it.
  const searchKey = search && key(search.line, search.end, search.old)
  const picker = search && <EmojiPicker sid={sid} onPick={(e) => toggle(e, search)} onClose={() => setSearch(null)} />
  return (
    <div ref={gut} className="fb-gutter" style={at}>
      {[...marked].map(([k, m]) => tops.has(k) && (
        <div key={k} className="rail-row" style={{ top: tops.get(k) }}>
          <div className="rail-ack">
            <button ref={row && key(row.line, row.end, row.old) === k ? btn : undefined} className={`react-mark${m.draft ? ' draft' : ''}`}
              onPointerDown={(e) => {
                const x = targets().find((el) => keyOf(el) === k)
                if (x) { const t = targetOf(x); press(t, () => comment(t))(e) }
              }}>{m.emoji.map((em) => <span key={em} className="em">{em}</span>)}</button>
            {searchKey === k && picker}
          </div>
        </div>
      ))}
      {target && !marked.has(hereKey!) && (
        <div className="rail-row" style={{ top: target.top }}>
          <div className="rail-ack">
            <button ref={row ? btn : undefined} className="ack-btn" aria-label="React with your last emoji" onPointerDown={press(target, () => toggle(lastEmoji(), target))}>
              <span><span className="em">{lastEmoji()}</span></span>
            </button>
            {searchKey === hereKey && picker}
          </div>
        </div>
      )}
      {row && popFor(row)}
    </div>
  )
}
