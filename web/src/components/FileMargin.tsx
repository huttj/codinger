// Comments on a file in the Files tab, as the chat shows comments on its messages (Margin.tsx), with
// the same cards (NoteCard, SentCard): beside the text when there is room at its right (a gutter),
// level with the first line of the passage, cards that would overlap stacked downward, and the card you
// write in pinned to its passage. Without a gutter, a card shows under the last line of its passage
// while you write in it, after you click the passage, or while the pointer is on the passage.
// Used by the markdown document (MdDoc.tsx) and the code with line numbers (FileView.tsx).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LineComment } from '../../../shared/review.ts'
import { setHighlights } from '../anchoring.ts'
import { state, useStore, type LineDraft } from '../store.ts'
import { visibleBox } from '../util.ts'
import { focusField } from './Inputs.tsx'
import { CARD_W, focusCard, grabCard, GUTTER_GAP, NoteCard, onPassage, SentCard, Slides, type Grab } from './Margin.tsx'

const GAP = 10

// A comment that was sent: an id of its own for the card.
export type SentLine = LineComment & { id: string }

type Props = {
  sid: string
  box: React.RefObject<HTMLElement | null>      // the cards' layer covers it (position: relative)
  column: React.RefObject<HTMLElement | null>   // the text: the gutter is at its right
  drafts: LineDraft[]                           // comments not sent yet (no reactions)
  sent: SentLine[]
  rangesOf(c: LineComment): Range[]              // the passage of a comment on view
  gutter: boolean                               // cards beside the text when there is room
  onGutter?(on: boolean): void                  // there is room for the gutter, or not
  hover?: boolean                               // false: a card shows only after a click on its passage (the Board)
}

export function FileMargin({ sid, box, column, drafts, sent, rangesOf, gutter: want, onGutter, hover = true }: Props) {
  useStore()
  const layer = useRef<HTMLDivElement>(null)
  const focused = useRef<string | null>(null)
  const grab = useRef<Grab>(null)
  const slides = useRef<Slides>(null)
  slides.current ??= new Slides(() => layer.current, () => box.current?.closest<HTMLElement>('.fb-content'), () => keepRef.current())
  const [open, setOpen] = useState<string | null>(null)
  const [peek, setPeek] = useState<string | null>(null)
  const openRef = useRef(open), peekRef = useRef(peek)
  openRef.current = open
  peekRef.current = peek
  const items: (LineDraft | SentLine)[] = [...sent, ...drafts]
  const itemsRef = useRef(items)
  itemsRef.current = items
  const [room, setRoom] = useState(false)
  const gutter = want && room

  const focusOn = (c: LineComment | null) => setHighlights('focus', 'focus', c ? rangesOf(c) : [])

  const layout = () => {
    const b = box.current, col = column.current, el = layer.current
    if (!b || !col || !el) return
    const ib = b.getBoundingClientRect(), cb = col.getBoundingClientRect()
    const fits = want && ib.right - cb.right >= CARD_W + GUTTER_GAP + 12
    if (fits !== room) { setRoom(fits); onGutter?.(fits) }
    if (!el.children.length) return
    const cards = [...el.children] as HTMLElement[]
    const placed = cards.map((card) => {
      const c = itemsRef.current.find((x) => x.id === card.dataset.id)
      const ranges = c ? rangesOf(c) : []
      const first = ranges[0]?.getClientRects()[0]
      const lastRects = ranges.at(-1)?.getClientRects()
      const last = lastRects?.[lastRects.length - 1]
      const hidden = !first || (!fits && ![openRef.current, peekRef.current, state.focus].includes(card.dataset.id!))
      card.style.display = hidden ? 'none' : ''
      if (hidden) return null
      if (fits) {
        card.style.left = `${cb.right - ib.left + GUTTER_GAP}px`
        card.style.width = `${Math.min(CARD_W, ib.right - cb.right - GUTTER_GAP - 12)}px`
      } else {
        // Centred on the passage's last line, inside what shows of the text, or inside the passage's own
        // box when it has one (the Board's cards, [data-note-box]).
        const own = ranges[0]?.startContainer.parentElement?.closest<HTMLElement>('[data-note-box]')?.getBoundingClientRect()
        const vis = { left: Math.max(own?.left ?? cb.left, ib.left), right: Math.min(own?.right ?? cb.right, ib.right) }
        const w = Math.min(CARD_W, vis.right - vis.left - 8)
        const mid = (last!.left + last!.right) / 2 - ib.left
        card.style.width = `${w}px`
        card.style.left = `${Math.max(vis.left - ib.left + 4, Math.min(mid - w / 2, vis.right - ib.left - w - 4))}px`
      }
      return { card, want: fits ? first.top - ib.top - 6 : last!.bottom - ib.top + 6, h: card.offsetHeight, id: card.dataset.id }
    }).filter((x) => x != null)
    placed.sort((a, b) => a.want - b.want)
    const top: number[] = []
    let y = -Infinity
    placed.forEach((it, i) => { top[i] = Math.max(it.want, y + GAP); y = top[i] + it.h })
    // As in Margin.tsx: a new or open card sits at its lines before it gets the focus too.
    const pin = focused.current ?? state.focus ?? openRef.current
    const f = placed.findIndex((it) => it.id === pin)
    if (f >= 0) {
      top[f] = placed[f].want
      for (let i = f - 1; i >= 0; i--) top[i] = Math.min(top[i], top[i + 1] - GAP - placed[i].h)
      for (let i = f + 1; i < placed.length; i++) top[i] = Math.max(placed[i].want, top[i - 1] + placed[i - 1].h + GAP)
    }
    placed.forEach((it, i) => { it.card.style.top = `${Math.max(0, top[i])}px` })
    slides.current!.run()
  }
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  // The card you write in stays in view as it grows: the file scrolls to show all of it.
  const keepInView = () => {
    const card = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.note-card')
    const sc = box.current?.closest<HTMLElement>('.fb-content')
    if (!card || !sc || !layer.current?.contains(card) || slides.current!.running) return
    const over = card.getBoundingClientRect().bottom + 8 - Math.min(sc.getBoundingClientRect().bottom, visibleBox().bottom)
    if (over > 0) sc.scrollTop += over
  }
  const keepRef = useRef(keepInView)
  keepRef.current = keepInView

  useLayoutEffect(() => layout())
  useEffect(() => {
    const ro = new ResizeObserver(() => { layoutRef.current(); keepInView() })
    if (box.current) ro.observe(box.current)
    if (layer.current) for (const c of layer.current.children) ro.observe(c)
    const sc = box.current?.closest('.fb-content')
    const scroll = () => layoutRef.current()
    sc?.addEventListener('scroll', scroll, { passive: true })
    return () => { ro.disconnect(); sc?.removeEventListener('scroll', scroll) }
  }, [items.length, want])
  useEffect(() => { layoutRef.current() }, [open, peek])

  // A click on a passage puts the caret in its card (without a gutter, it shows the card first).
  // Without a gutter, the pointer on a passage shows its card; it goes one frame after the pointer leaves.
  useEffect(() => {
    const b = box.current
    if (!b) return
    const hit = (x: number, y: number) => itemsRef.current.find((c) => onPassage(rangesOf(c), x, y))
    const click = (e: MouseEvent) => {
      if (!getSelection()?.isCollapsed || (e.target as Element).closest('.note-card, a, button')) return
      const c = hit(e.clientX, e.clientY)
      if (!c) return
      if (!layer.current?.querySelector(`.note-card[data-id="${CSS.escape(c.id)}"]`)?.contains(document.activeElement)) slides.current!.prepare(c.id)
      setOpen(c.id)
      requestAnimationFrame(() => focusField(layer.current?.querySelector<HTMLElement>(`.note-card[data-id="${CSS.escape(c.id)}"] .ri-edit`)))
    }
    let leave = 0
    // The gap between a passage and its card under it counts as on the passage (as in the chat, Margin.tsx).
    const bridge = (x: number, y: number) => {
      const c = itemsRef.current.find((i) => i.id === peekRef.current)
      const card = c && layer.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(c.id)}"]`)
      if (!c || !card || card.style.display === 'none') return false
      const b = card.getBoundingClientRect()
      const bottom = Math.max(...rangesOf(c).flatMap((r) => [...r.getClientRects()].map((q) => q.bottom)))
      return x >= b.left && x <= b.right && y >= bottom - 2 && y <= b.top + 2
    }
    const move = (e: MouseEvent) => {
      if (!hover) return
      if ((e.target as Element).closest?.('.note-card, .sent-card') || bridge(e.clientX, e.clientY)) { cancelAnimationFrame(leave); return }
      const c = hit(e.clientX, e.clientY)
      cancelAnimationFrame(leave)
      if (c) { setPeek(c.id); return }
      leave = requestAnimationFrame(() => setPeek(null))
    }
    b.addEventListener('click', click)
    b.addEventListener('mousemove', move)
    return () => { b.removeEventListener('click', click); b.removeEventListener('mousemove', move); cancelAnimationFrame(leave) }
  }, [])

  // Without a gutter, a press outside the open card puts it away.
  useEffect(() => {
    if (gutter || !open) return
    const away = (e: PointerEvent) => {
      if ((e.target as Element).closest?.('.note-card')) return
      const c = itemsRef.current.find((x) => x.id === open)
      if (c && onPassage(rangesOf(c), e.clientX, e.clientY)) return
      setOpen(null)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open, gutter])

  return (
    <div className={`margin fb-margin${gutter ? ' gutter' : ''}`} ref={layer} onPointerDownCapture={(e) => grabCard(e, grab)}>
      {items.map((c) => 'kind' in c ? (
        <NoteCard
          key={c.id} sid={sid} note={c as LineDraft} onOpen={() => setOpen(c.id)}
          onHover={(on) => focusOn(on ? c : null)}
          onFocus={() => {
            if (state.focus === c.id) state.focus = null
            focused.current = c.id
            setOpen(c.id)
            focusCard(c.id, grab, slides.current!, layout, keepInView)
            focusOn(c)
          }}
          onBlur={() => {
            if (focused.current === c.id) focused.current = null
            focusOn(null)
            setTimeout(() => { if (!layer.current?.querySelector(`.note-card[data-id="${CSS.escape(c.id)}"]`)?.contains(document.activeElement)) setOpen((o) => o === c.id ? null : o) }, 250)
          }}
        />
      ) : (
        <SentCard key={c.id} sid={sid} n={c} onHover={(on) => focusOn(on ? c : null)} />
      ))}
    </div>
  )
}
