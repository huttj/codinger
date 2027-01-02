// Comment cards in the margin, the way Marginer lays them out: each card sits
// level with the first line of its highlight, cards that would overlap stack
// downward, and the focused card is pinned to its highlight, pushing its
// neighbours out of the way. When the transcript is too narrow for a gutter,
// a card shows only while you write in it, after you click its highlight, or
// while you hover the highlight: under the highlight's last line, centred on
// it, over the text that follows.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { copyPassage, rangesFor, setHighlights } from '../anchoring.ts'
import { addDraft, draftKey, draftsOf, cwdOf, machineOf, removeDraft, state, uid, updateDraft, useKey, useStore, type ArtDraft, type LineDraft, type NoteDraft } from '../store.ts'
import type { Anchor, Event, ImageRef } from '../../../shared/types.ts'
import { isReaction, topEmoji, usedEmoji } from '../emoji.ts'
import { holdKeyboard, renderMd, visibleBox } from '../util.ts'
import { EmojiPicker } from './EmojiPicker.tsx'
import { focusField, RichInput, sendFromComment, Thumbs } from './Inputs.tsx'
import { CheckIcon, CopyIcon, XIcon } from './Icons.tsx'
import { TextDialog, WithPastes } from './Paste.tsx'

export const CARD_W = 272
export const GUTTER_GAP = 20
const GAP = 10

// Card: a comment that the card can hold, a comment on lines of a file too (FileMargin.tsx).
type Card = NoteDraft | ArtDraft | LineDraft
const isEmpty = (d: Card) => !d.text.trim() && !(d.kind !== 'line' && d.images.length)
// Where a comment is: the reactions to the same passage are the ones with the same place.
// A comment on lines is at its lines and its quote: two words of one line are two places.
const placeOf = (d: Card) => d.kind === 'line' ? JSON.stringify([d.path, d.line, d.end, !!d.old, d.quote ?? '']) : JSON.stringify(d.anchor)

const msgEl = (sid: string, msg: string) => document.querySelector<HTMLElement>(`[data-sid="${sid}"][data-msg="${msg}"]`)
export const rangesOfNote = (sid: string, d: { anchor: NoteDraft['anchor'] }) => {
  const el = msgEl(sid, d.anchor.msg)
  return el ? rangesFor(d.anchor, el) : []
}

// Is the point on the passage? Each line's box reaches down to the next line of
// the passage, so the gap between two lines counts as on it.
export function onPassage(ranges: Range[], x: number, y: number) {
  const rects = ranges.flatMap((r) => [...r.getClientRects()]).sort((a, b) => a.top - b.top)
  return rects.some((b, i) => {
    const next = rects.slice(i + 1).find((n) => n.top >= b.bottom)
    const bottom = next && next.top - b.bottom < b.height ? next.top : b.bottom
    return x >= b.left && x <= b.right && y >= b.top && y <= bottom
  })
}

// Darken one comment's passage while its card (or its sent copy) is hovered or focused.
export function focusPassage(sid: string, d: { anchor: NoteDraft['anchor'] } | null) {
  setHighlights('focus', 'focus', d ? rangesOfNote(sid, d) : [])
}

// A press on a card that does not have the focus, so that the focus that follows can keep the card
// where it is on the screen (focusCard).
export type Grab = { id: string; at: number } | null
export function grabCard(e: React.PointerEvent, grab: { current: Grab }) {
  const card = (e.target as Element).closest<HTMLElement>('.note-card')
  grab.current = card?.dataset.id && !card.contains(document.activeElement) ? { id: card.dataset.id, at: performance.now() } : null
}

// A card that gets the focus sits at its passage (layout), and stays in view (keepInView). After a
// press on the card, its passage may be out of view: then the card stays where it was on the screen,
// and the scroller scrolls by the distance the card moved, so the passage slides to the card.
export function focusCard(id: string, grab: { current: Grab }, slides: Slides, layout: () => void, keepInView: () => void) {
  const g = grab.current
  grab.current = null
  if (g?.id === id && performance.now() - g.at < 1000) slides.prepare(id, true)
  layout()
  keepInView()
}

// When a click pins a card, the cards slide to their new places over a short time, not at once:
// prepare() notes where each card is before the change, and the next layout calls run(). When you
// pressed the card (keep), the scroller scrolls by the distance that card moved, in step with the
// cards, so that card keeps its place on the screen and the others move around it. Either way the
// scroll also brings all of the card into view. A wheel or a touch stops the slide where it is.
// Then after() runs (keepInView, which waits while cards slide).
export class Slides {
  running = false
  private old: Map<HTMLElement, number> | null = null
  private at = 0
  private target: string | null = null
  private keep = false
  private stop: (() => void) | null = null
  private layer: () => HTMLElement | null
  private scroller: () => HTMLElement | null | undefined
  private after: () => void
  constructor(layer: () => HTMLElement | null, scroller: () => HTMLElement | null | undefined, after: () => void) {
    this.layer = layer
    this.scroller = scroller
    this.after = after
  }

  prepare(target: string, keep = false) {
    this.stop?.()
    const cards = ([...this.layer()?.children ?? []] as HTMLElement[]).filter((c) => c.style.display !== 'none')
    this.old = new Map(cards.map((c) => [c, parseFloat(c.style.top) || 0]))
    // No transition of top: the slide moves the cards itself.
    for (const c of cards) c.style.transition = 'none'
    this.at = performance.now()
    this.target = target
    this.keep = keep
  }

  run() {
    const old = this.old, sc = this.scroller()
    if (!old) return
    this.old = null
    const cards = [...old.keys()]
    const top = (c: HTMLElement) => parseFloat(c.style.top) || 0
    const clear = () => { for (const c of cards) c.style.transform = c.style.transition = '' }
    const card = this.layer()?.querySelector<HTMLElement>(`.note-card[data-id="${CSS.escape(this.target ?? '')}"]`)
    const s0 = sc?.scrollTop ?? 0
    let s1 = s0
    if (sc && card && card.style.display !== 'none') {
      if (this.keep && old.has(card)) s1 += top(card) - old.get(card)!
      // The scroll that shows all of the card at the end; when it is too tall, its top.
      const view = sc.getBoundingClientRect(), y0 = card.getBoundingClientRect().top, h = card.offsetHeight
      const yAt = (s: number) => y0 - (s - s0)
      const bottom = Math.min(view.bottom, visibleBox().bottom) - 8
      if (yAt(s1) + h > bottom) s1 += yAt(s1) + h - bottom
      if (yAt(s1) < view.top + 8) s1 -= view.top + 8 - yAt(s1)
      s1 = Math.max(0, Math.min(sc.scrollHeight - sc.clientHeight, s1))
    }
    const moved = cards.some((c) => c.isConnected && c.style.display !== 'none' && Math.abs(old.get(c)! - top(c)) > 1)
    if (!sc || performance.now() - this.at > 1000 || (Math.abs(s1 - s0) < 2 && !moved)) return clear()
    let raf = 0
    const end = () => {
      cancelAnimationFrame(raf)
      clear()
      sc.removeEventListener('wheel', end)
      sc.removeEventListener('touchstart', end)
      this.running = false
      this.stop = null
      this.after()
    }
    sc.addEventListener('wheel', end, { passive: true })
    sc.addEventListener('touchstart', end, { passive: true })
    this.running = true
    this.stop = end
    const t0 = performance.now(), MS = 300
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / MS), e = 1 - (1 - k) ** 3
      // f: the part of the way done. With a scroll, the part the scroll did, so the kept card does not shake.
      let f = e
      if (Math.abs(s1 - s0) >= 2) { sc.scrollTop = s0 + (s1 - s0) * e; f = (sc.scrollTop - s0) / (s1 - s0) }
      for (const c of cards) c.style.transform = `translateY(${(old.get(c)! - top(c)) * (1 - f)}px)`
      if (k < 1) raf = requestAnimationFrame(step)
      else end()
    }
    step()
  }
}

type Props = { sid: string; inner: React.RefObject<HTMLDivElement | null>; column: React.RefObject<HTMLDivElement | null>; gutter: boolean; events: Event[] }

// What the margin shows: comments being written, comments already sent (read
// only), and reactions (an emoji alone), as small badges.
type Entry = { id: string; anchor: Anchor; kind: 'draft' | 'sent' | 'badge'; text: string; images?: ImageRef[]; draft?: NoteDraft }

function sentEntries(events: Event[]): Entry[] {
  const out: Entry[] = []
  for (const e of events) {
    if (e.t !== 'user') continue
    e.parts.forEach((p, i) => {
      // A reply to a whole item has no passage to sit beside.
      if (p.kind !== 'note' || !p.anchor.pieces.length) return
      // Reactions show beside their passage (AssistantMessage).
      if (isReaction(p.text) && !p.images?.length) return
      out.push({ id: `s${e.seq}.${i}`, anchor: p.anchor, kind: 'sent', text: p.text, images: p.images })
    })
  }
  return out
}

export function Margin({ sid, inner, column, gutter, events }: Props) {
  useStore()
  const drafts = draftsOf(sid).filter((d): d is NoteDraft => d.kind === 'note')
  const notes: Entry[] = [
    ...sentEntries(events),
    ...drafts.filter((d) => !d.reaction).map((d): Entry => ({ id: d.id, anchor: d.anchor, kind: 'draft', text: d.text, images: d.images, draft: d })),
  ]
  const layer = useRef<HTMLDivElement>(null)
  const focused = useRef<string | null>(null)
  const grab = useRef<Grab>(null)
  const slides = useRef<Slides>(null)
  slides.current ??= new Slides(() => layer.current, () => inner.current?.closest<HTMLElement>('.transcript'), () => keepRef.current())
  // Without a gutter: the one card showing.
  const [open, setOpen] = useState<string | null>(null)
  const openRef = useRef(open)
  openRef.current = open
  // Without a gutter: the card of the highlight under the pointer. It goes one frame after the pointer leaves; a click keeps it open.
  const [peek, setPeek] = useState<string | null>(null)
  const peekRef = useRef(peek)
  peekRef.current = peek

  const layout = () => {
    const box = inner.current, col = column.current, el = layer.current
    if (!box || !col || !el) return
    // No cards: nothing to place, and no read of the layout (it runs at each render of the page).
    if (!el.children.length) { if (box.style.minHeight) box.style.minHeight = ''; return }
    const ib = box.getBoundingClientRect()
    const cb = col.getBoundingClientRect()
    const cards = [...el.children] as HTMLElement[]
    const items = cards.map((card) => {
      const d = notes.find((n) => n.id === card.dataset.id)
      const ranges = d ? rangesOfNote(sid, d) : []
      const first = ranges[0]?.getClientRects()[0]
      const lastRects = ranges.at(-1)?.getClientRects()
      const last = lastRects?.[lastRects.length - 1]
      const badge = card.classList.contains('react-badge')
      // A new card (state.focus) shows at once, so that it can take the focus.
      const hidden = !first || (!gutter && !badge && ![openRef.current, peekRef.current, state.focus].includes(card.dataset.id!))
      card.style.display = hidden ? 'none' : ''
      if (hidden) return { card, want: null, h: 0, id: card.dataset.id }
      if (gutter) {
        card.style.left = `${cb.right - ib.left + GUTTER_GAP}px`
        if (!badge) card.style.width = `${Math.min(CARD_W, ib.right - cb.right - GUTTER_GAP - 12)}px`
      } else if (badge) {
        card.style.left = `${cb.right - ib.left + 2}px`
      } else {
        // Centred on the highlight's last line, inside the column.
        const w = Math.min(CARD_W, cb.width - 8)
        const mid = (last!.left + last!.right) / 2 - ib.left
        card.style.width = `${w}px`
        card.style.left = `${Math.max(cb.left - ib.left + 4, Math.min(mid - w / 2, cb.right - ib.left - w - 4))}px`
      }
      const want = gutter || badge ? first!.top - ib.top - 6 : last!.bottom - ib.top + 6
      return { card, want, h: card.offsetHeight, id: card.dataset.id }
    }).filter((it) => it.want != null)
    items.sort((a, b) => a.want! - b.want!)
    const top: number[] = []
    let y = -Infinity
    items.forEach((it, i) => { top[i] = Math.max(it.want!, y + GAP); y = top[i] + it.h })
    // A new card (state.focus) and an open one sit at their highlight before they get the focus too:
    // else, for a frame, a new card is at the end of a long stack, and keepInView scrolls down to it.
    const pin = focused.current ?? state.focus ?? openRef.current
    const f = items.findIndex((it) => it.id === pin)
    if (f >= 0) {
      top[f] = items[f].want!
      for (let i = f - 1; i >= 0; i--) top[i] = Math.min(top[i], top[i + 1] - GAP - items[i].h)
      for (let i = f + 1; i < items.length; i++) top[i] = Math.max(items[i].want!, top[i - 1] + items[i - 1].h + GAP)
    }
    let bottom = 0
    items.forEach((it, i) => {
      it.card.style.top = `${Math.max(0, top[i])}px`
      bottom = Math.max(bottom, Math.max(0, top[i]) + it.h)
    })
    // Cards hanging below the last message make room for themselves, with space to spare.
    const min = bottom ? `${bottom + 96}px` : ''
    if (box.style.minHeight !== min) box.style.minHeight = min
    slides.current!.run()
  }
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  // The card you write in stays in view as it grows, and when the keyboard comes up: the transcript scrolls to show all of it.
  // So does a card you open.
  const keepInView = () => {
    const card = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.note-card')
      ?? (openRef.current ? layer.current?.querySelector<HTMLElement>(`.note-card[data-id="${CSS.escape(openRef.current)}"]`) : null)
    const sc = inner.current?.closest<HTMLElement>('.transcript')
    // While cards slide, their boxes are not where they end: the slide calls this at its end.
    if (!card || !sc || !layer.current?.contains(card) || slides.current!.running) return
    const over = card.getBoundingClientRect().bottom + 8 - Math.min(sc.getBoundingClientRect().bottom, visibleBox().bottom)
    if (over > 0) sc.scrollTop += over
  }
  const keepRef = useRef(keepInView)
  keepRef.current = keepInView

  useLayoutEffect(() => layout())
  useEffect(() => {
    const ro = new ResizeObserver(() => { layoutRef.current(); keepInView() })
    if (inner.current) ro.observe(inner.current)
    if (layer.current) for (const c of layer.current.children) ro.observe(c)
    visualViewport?.addEventListener('resize', keepInView)
    return () => { ro.disconnect(); visualViewport?.removeEventListener('resize', keepInView) }
  }, [notes.length, gutter])
  useEffect(() => { layoutRef.current() }, [events, open, peek])
  useEffect(() => { if (open) keepInView() }, [open])

  // A click on a highlight puts the caret in its card (and without a gutter, shows the card).
  useEffect(() => {
    const box = inner.current
    if (!box) return
    const click = (e: MouseEvent) => {
      if (!getSelection()?.isCollapsed || (e.target as Element).closest?.('.note-card')) return
      const hit = notesRef.current.find((n) => n.kind === 'draft' && onPassage(rangesOfNote(sid, n), e.clientX, e.clientY))
      if (!hit) return
      holdKeyboard()
      // Its card and the cards around it slide to their new places (Slides).
      if (!layer.current?.querySelector(`.note-card[data-id="${CSS.escape(hit.id)}"]`)?.contains(document.activeElement)) slides.current!.prepare(hit.id)
      setOpen(hit.id)
      requestAnimationFrame(() => focusField(layer.current?.querySelector<HTMLElement>(`.note-card[data-id="${hit.id}"] .ri-edit`)))
    }
    box.addEventListener('click', click)
    return () => box.removeEventListener('click', click)
  }, [sid, gutter])

  // Highlights are painted, not elements, so hovering one is found by testing the
  // pointer against each comment's text boxes. The hovered comment's card lights
  // up and its passage darkens.
  const hovered = useRef<string | null>(null)
  useEffect(() => {
    const box = inner.current
    if (!box) return
    let raf = 0, timer = 0
    const show = (id: string | null) => {
      clearTimeout(timer)
      if (id) setPeek(id)
      else timer = window.setTimeout(() => setPeek(null), 16)
    }
    const set = (id: string | null) => {
      if (hovered.current === id) return
      hovered.current = id
      for (const c of layer.current?.children ?? []) c.classList.toggle('hover', (c as HTMLElement).dataset.id === id)
      const n = notesRef.current.find((x) => x.id === (id ?? focused.current))
      focusPassage(sid, n ?? null)
    }
    // Without a gutter, the gap between a highlight and the card under it counts as on the highlight.
    const bridge = (x: number, y: number) => {
      const n = !gutter && notesRef.current.find((d) => d.id === peekRef.current)
      const card = n && layer.current?.querySelector<HTMLElement>(`.note-card[data-id="${n.id}"]`)
      if (!n || !card || card.style.display === 'none') return null
      const b = card.getBoundingClientRect()
      const bottom = Math.max(...rangesOfNote(sid, n).flatMap((r) => [...r.getClientRects()].map((c) => c.bottom)))
      return x >= b.left && x <= b.right && y >= bottom && y <= b.top ? n.id : null
    }
    const move = (e: MouseEvent) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const t = e.target as Element | null
        const card = t?.closest?.<HTMLElement>('.note-card')
        // While a button is held (you select text), highlights and cards do not react to the pointer.
        if (e.buttons) { if (!card) { show(null); set(null) } return }
        if (card) return show(card.dataset.id ?? null) // the card handles its own hover
        const gap = bridge(e.clientX, e.clientY)
        if (gap) { show(gap); return set(gap) }
        if (!t?.closest?.('.assistant-text')) { show(null); return set(null) }
        const hit = notesRef.current.find((n) => onPassage(rangesOfNote(sid, n), e.clientX, e.clientY))
        show(hit?.id ?? null)
        set(hit?.id ?? null)
      })
    }
    const leave = () => { show(null); set(null) }
    box.addEventListener('mousemove', move)
    box.addEventListener('mouseleave', leave)
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); box.removeEventListener('mousemove', move); box.removeEventListener('mouseleave', leave) }
  }, [sid, gutter])
  const notesRef = useRef(notes)
  notesRef.current = notes
  // Without a gutter, a touch or click outside the open card puts it away at once: its field
  // may not have the focus, so no blur would take it away.
  useEffect(() => {
    if (gutter || !open) return
    const away = (e: PointerEvent) => {
      const card = layer.current?.querySelector<HTMLElement>(`.note-card[data-id="${open}"]`), t = e.target as Element
      if (!card || card.contains(t) || t.closest?.('.emoji-picker, .rail-row')) return
      if (card.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
      if (state.focus === open) state.focus = null
      setOpen(null)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open, gutter])

  return (
    <div className="margin" ref={layer} onPointerDownCapture={(e) => grabCard(e, grab)}>
      {notes.map((n) => n.kind === 'draft' ? (
        <NoteCard
          key={n.id} sid={sid} note={n.draft!} onOpen={() => setOpen(n.id)}
          onFocus={() => {
            if (state.focus === n.id) state.focus = null
            focused.current = n.id
            setOpen(n.id)
            focusCard(n.id, grab, slides.current!, layout, keepInView)
            focusPassage(sid, n)
          }}
          onBlur={() => {
            if (focused.current === n.id) focused.current = null
            focusPassage(sid, null)
            // Without a gutter, the card goes once the focus has left it.
            setTimeout(() => { if (!layer.current?.querySelector(`.note-card[data-id="${n.id}"]`)?.contains(document.activeElement)) setOpen((o) => o === n.id ? null : o) }, 250)
          }}
        />
      ) : n.kind === 'badge' ? (
        <button
          key={n.id} data-id={n.id} className={`react-badge${n.draft ? ' draft' : ''}`}
          onMouseEnter={() => focusPassage(sid, n)} onMouseLeave={() => focusPassage(sid, null)}
          onClick={() => { if (n.draft) { focusPassage(sid, null); removeDraft(sid, n.id) } }}
        >{n.text.trim()}</button>
      ) : (
        <SentCard key={n.id} sid={sid} n={n} />
      ))}
    </div>
  )
}

// A long comment folds to its first lines. "Show more" opens it in place or, when it is
// very long, in a dialog: in place it would push the cards under it far down.
// Also the card of a sent comment on an artifact (ArtifactNotes.tsx), with onHover.
export function SentCard({ sid, n, onHover = (on) => 'anchor' in n && focusPassage(sid, on ? n as Entry : null) }: { sid: string; n: { id: string; text: string; images?: ImageRef[] } | Entry; onHover?(on: boolean): void }) {
  const body = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<'short' | 'long' | 'huge'>('short')
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState(false)
  useLayoutEffect(() => {
    const box = body.current, inner = box?.firstElementChild
    if (!box || !inner || open) return
    // A comment folds only when the fold hides a fair part of it, not a line or two.
    const ro = new ResizeObserver(() => {
      const h = inner.scrollHeight / parseFloat(getComputedStyle(box).fontSize)
      setSize(h > 40 ? 'huge' : h > 14 ? 'long' : 'short')
    })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [open])
  const text = <><WithPastes text={n.text} render={renderMd} sid={sid} /><Thumbs images={n.images} sid={sid} /></>
  return (
    <div data-id={n.id} className="note-card sent" onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}>
      <div ref={body} className={`note-fold${size !== 'short' ? ' long' : ''}${open ? ' open' : ''}`}><div>{text}</div></div>
      {size !== 'short' && (
        <button className="link note-more" onClick={() => size === 'huge' ? setDialog(true) : setOpen(!open)}>{open ? 'Show less' : size === 'huge' ? 'Show all' : 'Show more'}</button>
      )}
      {dialog && <TextDialog title="Comment" onClose={() => setDialog(false)}><div className="comment-full">{text}</div></TextDialog>}
    </div>
  )
}

// Also the card of a comment on an artifact (ArtifactNotes.tsx), and on lines of a file (FileMargin.tsx).
// onHover: the pointer comes onto the card or leaves it (for a comment on a message, its passage darkens).
export function NoteCard({ sid, note, onOpen, onFocus, onBlur, onHover = (on) => note.kind === 'note' && focusPassage(sid, on ? note : null) }: { sid: string; note: Card; onOpen(): void; onFocus(): void; onBlur(): void; onHover?(on: boolean): void }) {
  // Its newest version: the Margin does not render again while you type in it (store.ts draftsChanged).
  useKey(draftKey(sid, note.id))
  const n = (draftsOf(sid).find((x) => x.id === note.id) as Card | undefined) ?? note
  const [focus] = useState(() => state.focus === note.id)
  const card = useRef<HTMLDivElement>(null)
  // A new card stays open even if the focus misses it, as a phone allows a focus only in a touch
  // handler (a selection can end with none). Then a touch elsewhere takes it away while empty.
  useEffect(() => {
    if (state.focus !== note.id) return
    state.focus = null
    onOpen()
    const away = (e: PointerEvent) => {
      if (card.current?.contains(e.target as Node) || card.current?.contains(document.activeElement)) return
      document.removeEventListener('pointerdown', away)
      const d = draftsOf(sid).find((x) => x.id === note.id) as Card | undefined
      if (d && isEmpty(d)) removeDraft(sid, note.id)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [note.id])
  // A comment of more than one line moves its image button down under the X (data-multi), so its
  // text can use that width. It counts the lines with the button at the top, else a line that fits
  // only without the button would change the state again and again.
  const measure = () => {
    const el = card.current, ed = el?.querySelector<HTMLElement>('.ri-edit')
    if (!el || !ed) return
    el.removeAttribute('data-multi')
    el.toggleAttribute('data-multi', ed.scrollHeight > 30)
  }
  useLayoutEffect(measure, [n.text])
  // An image that loads, or a new width of the card, can change the lines.
  useEffect(() => {
    const el = card.current!
    let width = el.offsetWidth, frame = 0
    el.addEventListener('load', measure, true)
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth === width) return
      width = el.offsetWidth
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    })
    ro.observe(el)
    return () => { el.removeEventListener('load', measure, true); ro.disconnect(); cancelAnimationFrame(frame) }
  }, [])
  const [picking, setPicking] = useState(false)
  // The passage's reactions (not sent yet), which the emoji row shows first, on.
  const k = placeOf(note)
  const whole = (d: Card) => d.kind === 'note' && !!d.whole
  const reactions = draftsOf(sid).filter((d): d is Card => d.kind === note.kind && !!d.reaction && whole(d) === whole(note) && placeOf(d) === k)
  const on = [...new Set(reactions.map((d) => d.text.trim()))]
  // An emoji from the row is a reaction, never text in the comment: a click on one that is on takes it
  // off, any other adds it. The card stays, with the caret in it, so you can add words; left empty, it
  // goes as usual and only the reaction stays.
  const react = (r: string) => {
    if (on.includes(r)) for (const d of reactions) { if (d.text.trim() === r) removeDraft(sid, d.id) }
    else {
      usedEmoji(r, sid)
      addDraft(sid, note.kind === 'line' ? { ...note, id: uid(), text: r, reaction: true, createdAt: Date.now() } : { ...note, id: uid(), text: r, images: [], reaction: true, createdAt: Date.now() })
      state.focus = null
    }
    const ed = card.current?.querySelector<HTMLElement>('.ri-edit')
    if (ed && document.activeElement !== ed) focusField(ed)
  }
  // A new comment took the selection, so ⌘C / Ctrl+C in an empty card copies the passage, and the card
  // says so for a moment and goes. The copy button does the same; a card with words in it stays.
  const quote = note.kind === 'artifact' ? '' : note.quote ?? ''
  const [copied, setCopied] = useState(false)
  const copy = () => void copyPassage(note.id, quote).then((ok) => {
    if (!ok) return
    setCopied(true)
    setTimeout(() => {
      setCopied(false)
      const d = draftsOf(sid).find((x) => x.id === note.id) as Card | undefined
      if (d && isEmpty(d)) { onHover(false); removeDraft(sid, note.id) }
    }, 700)
  })
  // By the key's place too, for a keyboard with other letters (Cyrillic, Greek).
  const isCopy = (e: React.KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'c' || (e.key > '\x7f' && e.code === 'KeyC'))
  return (
    <div
      className={`note-card${isEmpty(note) ? ' blank' : ''}`}
      data-id={note.id}
      ref={card}
      onFocus={onFocus}
      onKeyDown={(e) => {
        if (!quote || !isCopy(e) || !isEmpty(n) || !(e.target as Element).closest('.ri-edit')) return
        e.preventDefault()
        copy()
      }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => { if (!card.current?.contains(document.activeElement)) onHover(false) }}
      onBlur={() => {
        onBlur()
        // Clicked away from an empty comment: it leaves no trace. (Not while a
        // file dialog has the focus, while a file uploads into it, or while focus just moved within the card.)
        setTimeout(() => {
          const d = draftsOf(sid).find((x) => x.id === note.id) as Card | undefined
          if (d && isEmpty(d) && document.hasFocus() && !card.current?.querySelector('.ri-edit .loading') && !card.current?.contains(document.activeElement)) removeDraft(sid, note.id)
        }, 200)
      }}
    >
      <button className="card-x" title="Discard" onMouseDown={(e) => e.preventDefault()} onClick={() => { onHover(false); removeDraft(sid, note.id) }}><XIcon size={12} /></button>
      <RichInput
        value={n.text}
        machine={machineOf(sid)}
        uploadDir={cwdOf(sid)}
        onChange={(text) => updateDraft(sid, note.id, { text })}
        images={n.kind === 'line' ? [] : n.images}
        onImages={(images) => { if (n.kind !== 'line') updateDraft(sid, note.id, { images }) }}
        placeholder={copied ? 'Copied' : 'Comment'}
        autoFocus={focus}
        minRows={1}
        onSubmit={sendFromComment(sid)}
        onEscape={() => { if (isEmpty(n)) removeDraft(sid, note.id); else (document.activeElement as HTMLElement | null)?.blur() }}
      />
      {/* The emoji keep the focus in the comment; the picker's search field can take it. */}
      <div className="reactions" onMouseDown={(e) => { if (!(e.target as Element).closest('input')) e.preventDefault() }}>
        {/* The passage's reactions first, whatever they are, then your most used. */}
        {[...new Set([...on, ...topEmoji(8, sid)])].slice(0, Math.max(8, on.length)).map((r) => (
          <button key={r} className={on.includes(r) ? 'on' : ''} onClick={() => react(r)}>{r}</button>
        ))}
        <button className="more-emoji" onClick={() => setPicking(true)}>+</button>
        {quote && <button className="copy-passage" aria-label="Copy the passage" onClick={copy}>{copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}</button>}
        {picking && <EmojiPicker sid={sid} onPick={(r) => { react(r); setPicking(false) }} onClose={() => setPicking(false)} />}
      </div>
    </div>
  )
}
