// A text field that grows with its text and takes pasted or dropped images,
// which sit in the text where they were put (as image links, shared/images.ts).
// Other files go into the session's directory, and the text names them (shared/files.ts).
// A long paste goes in as one pill (shared/pastes.ts).
// An @ at the start of a word opens a menu of the sessions (Mentions.tsx).
// The text is markdown, drawn live (mdlive.ts): the field rebuilds itself from
// the text after each change, so it keeps its own undo history.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ImageRef } from '../../../shared/types.ts'
import { htmlToMarkdown } from '../htmlmd.ts'
import { activate, arrowKey, mentioned, deleteKey, enterKey, fenceKey, fromDom, gapKey, imageCaret, imgNode, nodeOffset, pasteText, pillText, plainBackspace, rangeAt, rangeOffset, render, select, selectionOffsets, snapCaret, sizeImg, uploadNode, wrapKey } from '../mdlive.ts'
import { imagesFrom, uploadImage } from '../util.ts'
import { machineOf, media, uploadFile } from '../store.ts'
import { MentionMenu, mentionMatches, mentionText } from './Mentions.tsx'
import type { SessionMeta } from '../../../shared/types.ts'
import { fileToken } from '../../../shared/files.ts'
import { isFilePaste, isLongPaste, pasteToken } from '../../../shared/pastes.ts'
import { ClipIcon, ImageIcon, XIcon } from './Icons.tsx'
import { PasteDialog } from './Paste.tsx'

type Props = {
  machine?: string   // the machine its images go to; the current one by default
  value: string
  onChange(v: string): void
  // Images attached the older way, beside the text rather than in it.
  images: ImageRef[]
  onImages(imgs: ImageRef[]): void
  // Where attached files go: the session's directory. Without it, the field takes images only;
  // with '', it asks for a directory first.
  uploadDir?: string
  // Set to a function that attaches files, for drops elsewhere (the whole chat is a drop zone).
  attachRef?: React.RefObject<((files: File[]) => void) | null>
  placeholder?: string
  autoFocus?: boolean
  onSubmit?(): void
  onEscape?(): void
  minRows?: number
  // Gets first look at keys; return true to swallow one (the slash menu does).
  onKey?(e: React.KeyboardEvent<HTMLElement>): boolean
}

function caretAt(x: number, y: number): Range | null {
  const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null }
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y)
    if (!p) return null
    const r = document.createRange()
    r.setStart(p.offsetNode, p.offset)
    return r
  }
  return document.caretRangeFromPoint?.(x, y) ?? null
}

type Snap = { v: string; s: number; e: number; t: number }

// Draw the text again, and keep the pills of files still on their way where they were.
// Returns true when the DOM changed, so that the caret has to go back to its place.
function draw(el: HTMLElement, v: string, machine?: string): boolean {
  const keep = [...el.querySelectorAll<HTMLElement>('[data-uploading]')].map((p) => [p, nodeOffset(el, p)] as const)
  const redrawn = render(el, v, machine)
  for (const [p, at] of keep) rangeAt(el, Math.min(at, v.length)).insertNode(p)
  return redrawn
}

// A phone's keyboard puts a space before a swiped word, sometimes also when one is there already: in
// one insert (" word"), or a space and then at once the word. Take the extra one out. Only the
// character goes: the text node and the caret stay, so the keyboard keeps its place (mdlive.ts, render).
// spaceAt: when the last space on its own went in. A space that you type comes well before the word.
// deleted: the change before this one (and before that space) took text out.
function dropSwipeSpace(el: HTMLElement, e: InputEvent, spaceAt: number, deleted: boolean) {
  const word = e.data ?? ''
  if (e.inputType !== 'insertText' || e.isComposing || !/^ ?[\p{L}\p{N}][^\s]* ?$/u.test(word) || !matchMedia('(pointer: coarse)').matches) return
  if (word[0] !== ' ' && e.timeStamp - spaceAt > 50) return
  const s = getSelection(), n = s?.anchorNode
  if (!s?.isCollapsed || !(n instanceof Text) || !el.contains(n)) return
  const before = n.data.slice(0, s.anchorOffset)
  if (!before.endsWith(word)) return
  // The space that the keyboard added, and the one before it.
  const at = before.length - word.length - (word[0] === ' ' ? 0 : 1)
  if (at < 1 || before[at] !== ' ') return
  // One letter just after a delete goes on with the word there: the keyboard still adds the space that
  // comes after a swiped word.
  if (word.trim().length === 1 ? deleted && !/\s/.test(before[at - 1]) : /[ \u00a0]/.test(before[at - 1])) n.deleteData(at, 1)
}

// Cmd+Left and Cmd+Right go to the start and the end of the line as drawn. With a pill in the
// field, Chrome goes to the start or the end of the whole field. Returns true when it moved.
function lineKey(el: HTMLElement, e: React.KeyboardEvent): boolean {
  if (!e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return false
  const s = getSelection()
  if (!s?.rangeCount || !el.contains(s.focusNode) || !el.querySelector('[contenteditable="false"], img')) return false
  const n = s.focusNode!, o = s.focusOffset
  const r = document.createRange()
  r.setStart(n, o)
  let box: DOMRect | undefined = r.getClientRects()[0]
  if (!box?.height) {
    const side = n.nodeType === Node.TEXT_NODE ? (o ? null : n.previousSibling) ?? n.nextSibling : n.childNodes[o - 1] ?? n.childNodes[o]
    box = side instanceof Element ? side.getBoundingClientRect() : undefined
  }
  if (!box?.height) return false
  const f = el.getBoundingClientRect(), cs = getComputedStyle(el)
  const left = f.left + el.clientLeft + parseFloat(cs.paddingLeft)
  const right = f.left + el.clientLeft + el.clientWidth - parseFloat(cs.paddingRight) - 1
  const at = caretAt(e.key === 'ArrowLeft' ? left : right, box.top + box.height / 2)
  if (!at || !el.contains(at.startContainer)) return false
  let node: Node = at.startContainer, off = at.startOffset
  // A point on a pill is before or after it.
  const pill = (node instanceof Element ? node : node.parentElement)?.closest('[contenteditable="false"]')
  if (pill && el.contains(pill)) { node = pill.parentNode!; off = [...node.childNodes].indexOf(pill) + (e.key === 'ArrowLeft' ? 0 : 1) }
  if (e.shiftKey) s.extend(node, off)
  else s.collapse(node, off)
  return true
}

// The box of a caret at a DOM position: its x, and the top and bottom of its line. A caret just
// before a newline, or next to an element, has no box of its own, so the character or the element
// beside it gives one. On an empty line there is none: null.
function caretBox(n: Node, o: number): { x: number; top: number; bottom: number } | null {
  const r = document.createRange()
  r.setStart(n, o)
  const own = r.getClientRects()[0]
  if (own?.height) return { x: own.left, top: own.top, bottom: own.bottom }
  const side = (k: Node | null | undefined, after: boolean) => {
    if (k instanceof Element && k.nodeName !== 'BR') {
      const b = k.getBoundingClientRect()
      return b.height ? { x: after ? b.left : b.right, top: b.top, bottom: b.bottom } : null
    }
    if (k?.nodeType !== Node.TEXT_NODE) return null
    const t = k.textContent ?? '', i = after ? 0 : t.length - 1
    if (!t || t[i] === '\n') return null
    const c = document.createRange()
    c.setStart(k, i)
    c.setEnd(k, i + 1)
    const b = c.getClientRects()[0]
    return b?.height ? { x: after ? b.left : b.right, top: b.top, bottom: b.bottom } : null
  }
  if (n.nodeType === Node.TEXT_NODE) {
    const t = n.textContent ?? ''
    if (o > 0 && t[o - 1] !== '\n') {
      r.setStart(n, o - 1)
      r.setEnd(n, o)
      const b = r.getClientRects()[0]
      if (b?.height) return { x: b.right, top: b.top, bottom: b.bottom }
    }
    if (o < t.length && t[o] !== '\n') {
      r.setStart(n, o)
      r.setEnd(n, o + 1)
      const b = r.getClientRects()[0]
      if (b?.height) return { x: b.left, top: b.top, bottom: b.bottom }
    }
    return (o === 0 ? side(n.previousSibling, false) : null) ?? (o === t.length ? side(n.nextSibling, true) : null)
  }
  return side(n.childNodes[o - 1], false) ?? side(n.childNodes[o], true)
}

// Where the caret aims on Up and Down: the x it had when the moves started, while each move
// lands where the last one put it.
const goals = new WeakMap<HTMLElement, { x: number; at: number }>()

// Up and Down go to the same x on the line above or below. Chrome got it wrong from a line that is
// an inline block (a list item, a quote): Down went to the end of the field, or to a place after the
// line where the caret did not show. Returns true when it moved; else the browser moves the caret.
function verticalKey(el: HTMLElement, e: React.KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false
  const s = getSelection()
  if (!s?.rangeCount || !el.contains(s.focusNode)) return false
  const down = e.key === 'ArrowDown'
  const f = el.getBoundingClientRect()
  const top = f.top + el.clientTop, bottom = top + el.clientHeight
  let box = caretBox(s.focusNode!, s.focusOffset)
  if (!box) return false
  // The line to go to must be in view to find a place on it: scroll the field by a line first.
  const LINE = 24
  if (down && box.bottom + LINE > bottom) el.scrollTop += box.bottom + LINE - bottom
  if (!down && box.top - LINE < top) el.scrollTop -= top - (box.top - LINE)
  box = caretBox(s.focusNode!, s.focusOffset)
  if (!box) return false
  const from = document.createRange()
  from.setStart(s.focusNode!, s.focusOffset)
  const g = goals.get(el)
  const x = g && g.at === rangeOffset(el, from) ? g.x : box.x
  for (let d = 1; d <= 60; d += 3) {
    const y = down ? box.bottom + d : box.top - d
    if (y < top || y > bottom) break
    const at = caretAt(x, y)
    if (!at || !el.contains(at.startContainer)) continue
    // Only a place past the caret, on another line, counts.
    if (from.comparePoint(at.startContainer, at.startOffset) !== (down ? 1 : -1)) continue
    const b = caretBox(at.startContainer, at.startOffset)
    if (b && (down ? b.top < box.bottom - 2 : b.bottom > box.top + 2)) continue
    let node: Node = at.startContainer, off = at.startOffset
    // A point on a pill is before it.
    const pill = (node instanceof Element ? node : node.parentElement)?.closest('[contenteditable="false"]')
    if (pill && el.contains(pill)) { node = pill.parentNode!; off = [...node.childNodes].indexOf(pill) }
    if (e.shiftKey) s.extend(node, off)
    else s.collapse(node, off)
    from.setStart(node, off)
    goals.set(el, { x, at: rangeOffset(el, from) })
    return true
  }
  return false
}

// Give a field the focus with the caret at its end, so that on iOS it takes the typing (a
// contenteditable with the focus but no caret there takes none). What worked there, step by step:
// - focus without a scroll of the page (iOS scrolled the passage away), the caret at the end;
// - the caret set again a moment later (60 and 300 ms);
// - the focus tried again (150 ms) if it missed, while nothing or the hidden field that holds
//   the keyboard (holdKeyboard) has it;
// - for a second, a selection outside the field moves back into it: iOS finishes a selection in
//   the message after the touch that ends it, and puts it over the caret.
// Returns what stops the rest.
function takeFocus(el: HTMLElement): () => void {
  const end = () => select(el, fromDom(el).length)
  const go = () => { el.focus({ preventScroll: true }); end() }
  go()
  const timers = [60, 300].map((ms) => setTimeout(() => { if (document.activeElement === el) end() }, ms))
  timers.push(setTimeout(() => { if (!document.activeElement || document.activeElement === document.body || document.activeElement.matches('[data-hold-keyboard]')) go() }, 150))
  const back = () => {
    const s = getSelection()
    if (document.activeElement === el && s?.rangeCount && !el.contains(s.anchorNode)) end()
  }
  document.addEventListener('selectionchange', back)
  timers.push(setTimeout(() => document.removeEventListener('selectionchange', back), 1000))
  return () => { timers.forEach(clearTimeout); document.removeEventListener('selectionchange', back) }
}
// Focus a field from outside (a tap on a reaction, a highlight).
export function focusField(el: HTMLElement | null | undefined) {
  if (el) takeFocus(el)
}

// Cmd+Enter in a comment box (a note, an answer, a draft, a review note) presses the session's
// Send: the composer (SessionView.tsx) puts its handler here. It sends on the second press only.
export const commentSends = new Map<string, () => void>()
export const sendFromComment = (sid: string) => () => commentSends.get(sid)?.()

export function RichInput({ value, onChange, images, onImages, placeholder, autoFocus, onSubmit, onEscape, minRows = 2, onKey, machine, uploadDir, attachRef }: Props) {
  const ed = useRef<HTMLDivElement>(null)
  const fake = useRef<HTMLSpanElement>(null)       // the caret beside an image (mdlive.ts imageCaret)
  const last = useRef<string | null>(null)        // what this field last reported
  const caret = useRef<[number, number] | null>(null) // where the caret last was, as text offsets
  const composing = useRef(false)                  // an IME is mid-word: leave the DOM alone
  const spaceAt = useRef(-Infinity)                // when a space on its own last went in (dropSwipeSpace)
  const deleted = useRef(false)                    // the last change took text out (dropSwipeSpace)
  const past = useRef<Snap[]>([])                  // undo history, latest last
  const future = useRef<Snap[]>([])
  const change = useRef(onChange)
  change.current = onChange
  const [noDir, setNoDir] = useState(false)
  const [shown, setShown] = useState<HTMLElement | null>(null)  // the paste pill whose text shows
  // The @ menu: where its @ is in the text, what follows it, and the caret's box on the screen.
  const [men, setMen] = useState<{ start: number; q: string; at: DOMRect } | null>(null)
  const [menIndex, setMenIndex] = useState(0)
  const menClosed = useRef<number | null>(null)  // the @ whose menu Escape closed
  const findMention = () => {
    const el = ed.current
    const sel = el && document.activeElement === el ? selectionOffsets(el) : null
    const v = el ? fromDom(el) : ''
    // What follows the @ can have spaces (most names do), on one line; the menu closes when nothing matches.
    const m = sel && sel[0] === sel[1] ? /(?:^|[\s(\[])@((?:[^\s@][^@\n]{0,59})?)$/.exec(v.slice(0, sel[0])) : null
    const done = m && /^([0-9a-f]{8})(?:\s|$)/.exec(m[1])
    // Only at the end of the word you type (a space or a punctuation mark may follow), and not on a mention that is already done (the caret
    // that goes through a pill shows its text, and the menu would cover it).
    if (!m || composing.current || /^[^\s.,;:!?)\]'"’”]/.test(v.slice(sel![1])) || (done && mentioned(done[1]))) { menClosed.current = null; setMen(null); return }
    const start = sel![0] - m[1].length - 1
    if (menClosed.current === start) { setMen(null); return }
    menClosed.current = null
    const r = rangeAt(el!, start).getBoundingClientRect()
    setMen((o) => {
      if (o?.start !== start || o.q !== m[1]) setMenIndex(0)
      return { start, q: m[1], at: r.height ? r : el!.getBoundingClientRect() }
    })
  }
  const menList = men ? mentionMatches(men.q, machine) : []
  const pickMention = (x: SessionMeta) => {
    const el = ed.current!, sel = selectionOffsets(el)
    if (!men || !sel) return
    // A link with the session's name ([name](session:<id>)), so the text says who it names (in logs and
    // to the agent), and a kind (session:) that other kinds of mention (people, plugins) can join.
    const v = fromDom(el), t = mentionText(x, machine)
    setMen(null)
    edit(v.slice(0, men.start) + t + v.slice(sel[1]), men.start + t.length)
  }
  const mentionKey = (e: React.KeyboardEvent) => {
    if (!men || !menList.length || e.metaKey || e.ctrlKey || e.altKey) return false
    if (e.key === 'ArrowDown') setMenIndex((i) => (i + 1) % menList.length)
    else if (e.key === 'ArrowUp') setMenIndex((i) => (i - 1 + menList.length) % menList.length)
    else if (e.key === 'Enter' || e.key === 'Tab') pickMention(menList[Math.min(menIndex, menList.length - 1)])
    else if (e.key === 'Escape') { menClosed.current = men.start; setMen(null) }
    // The right arrow closes it too, and moves on as it does (at the end of the text, it does nothing).
    else if (e.key === 'ArrowRight') { menClosed.current = men.start; setMen(null); return false }
    else return false
    return true
  }

  const emit = (v: string) => {
    const el = ed.current!
    el.toggleAttribute('data-empty', !v && !el.querySelector('img'))
    if (v === last.current) return
    last.current = v
    change.current(v)
  }
  // Typing within a moment of the last change is one step to undo, up to a space or line break.
  const record = (v: string, sel: [number, number] | null) => {
    const now = Date.now(), top = past.current.at(-1)
    const snap = { v, s: sel?.[0] ?? v.length, e: sel?.[1] ?? v.length, t: now }
    const breaks = /\s/.test(v[snap.s - 1] ?? '')
    if (top && top.v !== v && now - top.t < 600 && past.current.length > 1 && !breaks) past.current[past.current.length - 1] = snap
    else if (!top || top.v !== v) past.current.push(snap)
    if (past.current.length > 200) past.current.shift()
    future.current = []
  }
  const apply = (snap: Snap) => {
    const el = ed.current!
    draw(el, snap.v, machine)
    select(el, snap.s, snap.e)
    activate(el)
    reveal(el, snap.e === snap.v.length)
    emit(snap.v)
  }
  const undo = () => { if (past.current.length > 1) { future.current.push(past.current.pop()!); apply(past.current.at(-1)!) } }
  const redo = () => { const s = future.current.pop(); if (s) { past.current.push(s); apply(s) } }

  // After the browser changes the DOM: read the text, draw it again, put the caret back.
  const sync = () => {
    const el = ed.current!
    const sel = selectionOffsets(el)
    const v = fromDom(el)
    // An image still uploading is not in the text yet; drawing again would drop it.
    if (!composing.current && !el.querySelector('img.loading')) {
      // Plain typing leaves the DOM as the browser made it. Then the selection stays untouched too: on a
      // phone, setting it makes the keyboard lose the word it corrects.
      const redrawn = draw(el, v, machine)
      if (redrawn && sel && document.activeElement === el) select(el, sel[0], sel[1])
    }
    activate(el)
    if (sel) reveal(el, sel[1] === v.length)
    if (v !== last.current) record(v, sel)
    emit(v)
  }

  useLayoutEffect(() => {
    const el = ed.current!
    if (value === last.current) return
    last.current = value
    draw(el, value, machine)
    el.toggleAttribute('data-empty', !value)
    past.current = [{ v: value, s: value.length, e: value.length, t: 0 }]
    future.current = []
    if (document.activeElement === el) select(el, value.length)
  }, [value])

  useEffect(() => {
    const el = ed.current!
    if (!autoFocus) return
    return takeFocus(el)
  }, [autoFocus])

  useEffect(() => {
    const save = () => {
      const el = ed.current
      if (!el) return
      const sel = selectionOffsets(el)
      if (sel) caret.current = sel
      if (document.activeElement === el) snapCaret(el)
      activate(el)
      imageCaret(el, fake.current!)
      findMention()
    }
    // An image that loads changes size, and so moves the caret.
    const loaded = () => { if (ed.current) imageCaret(ed.current, fake.current!) }
    const el = ed.current!
    document.addEventListener('selectionchange', save)
    el.addEventListener('load', loaded, true)
    return () => { document.removeEventListener('selectionchange', save); el.removeEventListener('load', loaded, true) }
  }, [])

  // Each image shows at once, from the file here. When its upload is done, the server's copy takes its
  // place once that has loaded: on another machine that takes a moment, and the image would go blank.
  async function add(files: File[], at: Range | null) {
    const el = ed.current!
    for (const f of files) {
      const local = URL.createObjectURL(f)
      const img = imgNode(local)
      const r = at && el.contains(at.startContainer) ? at : caret.current ? rangeAt(el, caret.current[0], caret.current[1]) : endOf(el)
      r.deleteContents()
      r.insertNode(img)
      r.setStartAfter(img)
      r.collapse(true)
      if (document.activeElement === el) { const s = getSelection()!; s.removeAllRanges(); s.addRange(r) }
      at = r
      el.removeAttribute('data-empty')
      try {
        const ref = await uploadImage(f, machine)
        if (img.naturalWidth) sizeImg(img, { w: img.naturalWidth, h: img.naturalHeight })
        img.dataset.url = ref.url
        img.classList.remove('loading')
        const kept = new Image()
        kept.src = media(ref.url, machine)
        // If it does not load, the image stays the local one.
        kept.decode().then(() => { img.src = kept.src; URL.revokeObjectURL(local) }, () => {})
      } catch { img.remove(); URL.revokeObjectURL(local) /* the store shows the error */ }
      sync()
      at = caret.current ? rangeAt(el, caret.current[1]) : null
    }
  }

  // Images go in the text as images; other files into uploadDir, or into its folder `sub`. Each file
  // shows at once as a pill with a spinner where it was dropped, and goes in the text there once it is uploaded.
  function attach(files: File[], at: Range | null, sub?: string) {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    const rest = uploadDir == null ? [] : files.filter((f) => !f.type.startsWith('image/'))
    if (imgs.length) void add(imgs, at)
    if (!rest.length) return
    if (!uploadDir?.trim()) { setNoDir(true); return }
    setNoDir(false)
    const el = ed.current!
    const r = at && el.contains(at.startContainer) ? at : rangeAt(el, caret.current?.[1] ?? fromDom(el).length)
    r.collapse(true)
    const pills = rest.map((f) => {
      const p = uploadNode(f.name)
      r.insertNode(p)
      r.setStartAfter(p)
      return p
    })
    el.removeAttribute('data-empty')
    void (async () => {
      for (const [i, f] of rest.entries()) {
        const pill = pills[i]
        try {
          const name = await uploadFile(f, sub ? `${uploadDir.replace(/[\\/]+$/, '')}/${sub}` : uploadDir, machine, (share) => {
            const s = pill.querySelector<HTMLElement>('.ri-file-pct')
            if (s) s.textContent = `${Math.floor(share * 100)}%`
            return el.contains(pill)
          })
          if (!name) throw new Error('no upload')
          // Its × stops it: the file is in the directory, but the text does not name it.
          if (!el.contains(pill)) continue
          const pos = nodeOffset(el, pill)
          const sel = selectionOffsets(el)
          pill.remove()
          const v = fromDom(el)
          const t = (pos && !/\s/.test(v[pos - 1]) ? ' ' : '') + fileToken(sub ? `${sub}/${name}` : name) + (/^\S/.test(v.slice(pos)) ? ' ' : '')
          // The caret stays where it was in the text around the new name.
          const move = (o: number) => o >= pos ? o + t.length : o
          edit(v.slice(0, pos) + t + v.slice(pos), sel ? move(sel[0]) : pos + t.length, sel ? move(sel[1]) : pos + t.length)
        } catch { pill.remove() /* the store shows the error */ }
      }
    })()
  }

  if (attachRef) attachRef.current = (files) => attach(files, null)

  // A file pill moves where it is dropped; its × removes it.
  const dragged = useRef<HTMLElement | null>(null)
  const PILL = 'application/x-codinger-file'
  const movePill = (e: React.DragEvent) => {
    const el = ed.current!, pill = dragged.current, at = caretAt(e.clientX, e.clientY)
    dragged.current = null
    if (!pill || !el.contains(pill) || !at || !el.contains(at.startContainer)) return
    const v = fromDom(el), from = nodeOffset(el, pill), len = pillText(pill).length
    let to = rangeOffset(el, at)
    if (to >= from && to <= from + len) return
    if (to > from) to -= len
    const rest = v.slice(0, from) + v.slice(from + len)
    edit(rest.slice(0, to) + v.slice(from, from + len) + rest.slice(to), to + len)
  }
  const removePill = (pill: HTMLElement) => {
    const el = ed.current!, v = fromDom(el), from = nodeOffset(el, pill)
    edit(v.slice(0, from) + v.slice(from + pillText(pill).length), from)
  }
  // "Put it in the text": the pill becomes the text it stands for.
  const unfold = (pill: HTMLElement) => {
    const el = ed.current!
    if (!el.contains(pill)) return
    const v = fromDom(el), from = nodeOffset(el, pill), t = pasteText.get(pill) ?? ''
    edit(v.slice(0, from) + t + v.slice(from + pillText(pill).length), from + t.length)
  }

  // Markdown keys and Enter change the text here, not in the DOM.
  const keyEdit = (e: React.KeyboardEvent) => {
    const el = ed.current!
    const sel = selectionOffsets(el)
    if (!sel || composing.current) return false
    const plainEnter = e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === 'Backspace' && matchMedia('(pointer: coarse)').matches && plainBackspace(el)) return false
      const d = deleteKey(el, fromDom(el), sel[0], sel[1], e.key === 'Backspace')
      if (!d) return false
      deleted.current = true
      // Like typing: deletes within a moment of each other are one step to undo.
      draw(el, d.value, machine)
      select(el, d.start)
      activate(el)
      reveal(el, d.start === d.value.length)
      record(d.value, [d.start, d.start])
      emit(d.value)
      return true
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const p = arrowKey(el, fromDom(el), sel[0], sel[1], e.key === 'ArrowLeft')
      if (p == null) return false
      select(el, p)
      activate(el)
      reveal(el, p === fromDom(el).length)
      return true
    }
    const r = plainEnter ? enterKey(fromDom(el), sel[0], sel[1]) : wrapKey(e, fromDom(el), sel[0], sel[1])
    if (!r) return false
    edit(r.value, r.start, r.end)
    return true
  }
  const edit = (v: string, s: number, e = s) => {
    const snap = { v, s, e, t: 0 }
    past.current.push(snap)
    future.current = []
    apply(snap)
  }

  // Copy gives the markdown as it is; the styled DOM would copy as odd indents.
  const copy = (e: React.ClipboardEvent, cut: boolean) => {
    const el = ed.current!
    const sel = selectionOffsets(el)
    if (!sel || sel[0] === sel[1]) return
    const v = fromDom(el)
    e.preventDefault()
    e.clipboardData.setData('text/plain', v.slice(sel[0], sel[1]))
    if (cut) edit(v.slice(0, sel[0]) + v.slice(sel[1]), sel[0])
  }
  // Paste keeps the formatting of rich text, as markdown. A long text goes in as one pill.
  const paste = (e: React.ClipboardEvent) => {
    const f = uploadDir == null ? imagesFrom(e.clipboardData) : [...e.clipboardData.files]
    if (f.length) { e.preventDefault(); attach(f, null); return }
    const el = ed.current!
    const sel = selectionOffsets(el)
    const html = e.clipboardData.getData('text/html')
    let t = ((html && htmlToMarkdown(html)) || e.clipboardData.getData('text/plain')).replace(/\r\n?/g, '\n')
    if (!sel || !t || composing.current) return
    e.preventDefault()
    // A very long text goes in as a file (shared/pastes.ts). With no folder to put it in, it stays a pill.
    if (isFilePaste(t) && uploadDir?.trim()) {
      // The file pill takes the place of the selected text, as pasted text does.
      if (sel[1] > sel[0]) { const v = fromDom(el); edit(v.slice(0, sel[0]) + v.slice(sel[1]), sel[0]) }
      const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '')
      attach([new File([t], `paste-${stamp}.txt`, { type: 'text/plain' })], rangeAt(el, sel[0]), '.codinger/pastes')
      return
    }
    const v = fromDom(el)
    // The pill goes in at the caret, in the line, as an image does.
    if (isLongPaste(t)) t = pasteToken(t)
    edit(v.slice(0, sel[0]) + t + v.slice(sel[1]), sel[0] + t.length)
  }

  return (
    <div
      className="rich-input"
      onDragOver={(e) => { if (imagesFrom(e.dataTransfer).length || e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(PILL)) e.preventDefault() }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(PILL)) { e.preventDefault(); movePill(e); return }
        const f = uploadDir == null ? imagesFrom(e.dataTransfer) : [...e.dataTransfer.files]
        if (f.length) { e.preventDefault(); attach(f, caretAt(e.clientX, e.clientY)) }
      }}
    >
      {images.length > 0 && (
        <div className="thumbs">
          {images.map((im, i) => (
            <span className="thumb" key={im.url + i}>
              <img src={media(im.url, machine)} alt="" />
              <button type="button" title="Remove image" onClick={() => onImages(images.filter((_, j) => j !== i))}><XIcon size={10} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="ri-field">
        <div
          ref={ed}
          className="ri-edit"
          contentEditable="plaintext-only"
          suppressContentEditableWarning
          role="textbox"
          aria-multiline
          data-placeholder={placeholder}
          style={{ minHeight: `${minRows * 20 + 12}px` }}
          onInput={(e) => {
            const n = e.nativeEvent as InputEvent
            dropSwipeSpace(ed.current!, n, spaceAt.current, deleted.current)
            if (n.data === ' ') {
              // Only a space that comes at once with a letter leaves this set for the letter.
              spaceAt.current = n.timeStamp
            } else deleted.current = n.inputType.startsWith('delete')
            sync()
          }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false; sync() }}
          onBeforeInput={(e) => {
            const t = (e.nativeEvent as InputEvent).inputType
            if (t === 'historyUndo') { e.preventDefault(); undo() }
            if (t === 'historyRedo') { e.preventDefault(); redo() }
          }}
          onScroll={() => imageCaret(ed.current!, fake.current!)}
          onMouseDown={(e) => {
            const x = (e.target as Element).closest('.ri-file-x')
            const pill = x?.closest<HTMLElement>('.ri-file')
            if (!pill) return
            e.preventDefault()
            if (pill.dataset.uploading != null) pill.remove()
            else removePill(pill)
          }}
          onClick={(e) => {
            const p = (e.target as Element).closest<HTMLElement>('.ri-paste')
            if (p && !(e.target as Element).closest('.ri-file-x')) setShown(p)
          }}
          onDragStart={(e) => {
            const pill = (e.target as Element).closest?.<HTMLElement>('.ri-file')
            if (!pill) return
            dragged.current = pill
            e.dataTransfer.setData(PILL, pill.dataset.file ?? '')
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={() => { dragged.current = null }}
          onBlur={() => { imageCaret(ed.current!, fake.current!); setMen(null) }}
          onPaste={paste}
          onCopy={(e) => copy(e, false)}
          onCut={(e) => copy(e, true)}
          onKeyDown={(e) => {
            if (mentionKey(e)) { e.preventDefault(); e.stopPropagation(); return }
            // A letter or a digit typed just after an old @<id> mention gets a space before it, so it does not
            // join the id (which would end the mention). Punctuation and a space go in as they are.
            if (/^[\p{L}\p{N}]$/u.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey && !composing.current) {
              const el = ed.current!, sel = selectionOffsets(el)
              const m = sel && sel[0] === sel[1] ? /(?:^|[^\w@.])@([0-9a-f]{8})$/.exec(fromDom(el).slice(0, sel[0])) : null
              if (m && mentioned(m[1])) { e.preventDefault(); const v = fromDom(el); edit(v.slice(0, sel![0]) + ' ' + e.key + v.slice(sel![0]), sel![0] + 2); return }
            }
            if (onKey?.(e)) { e.preventDefault(); return }
            if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
              const p = fenceKey(ed.current!, e.key === 'ArrowUp')
              if (p != null) { e.preventDefault(); select(ed.current!, p); activate(ed.current!); return }
            }
            if (lineKey(ed.current!, e)) { e.preventDefault(); return }
            if (verticalKey(ed.current!, e)) { e.preventDefault(); return }
            gapKey(e.nativeEvent)
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return }
            if (keyEdit(e)) { e.preventDefault(); return }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmit) { e.preventDefault(); onSubmit() }
            if (e.key === 'Escape' && onEscape) { e.preventDefault(); onEscape() }
          }}
        />
        <span ref={fake} className="ri-caret" hidden />
        <label className="attach" title={uploadDir == null ? 'Attach images' : 'Attach images or files'} onMouseDown={(e) => e.preventDefault()}>
          <input type="file" accept={uploadDir == null ? 'image/*' : undefined} multiple hidden onChange={(e) => { attach([...(e.target.files ?? [])], null); e.target.value = '' }} />
          {uploadDir == null ? <ImageIcon /> : <ClipIcon />}
        </label>
      </div>
      {men && menList.length > 0 && <MentionMenu list={menList} index={Math.min(menIndex, menList.length - 1)} at={men.at} machine={machine} onPick={pickMention} onMark={setMenIndex} />}
      {shown && <PasteDialog text={pasteText.get(shown) ?? ''} onClose={() => setShown(null)} onUnfold={() => { unfold(shown); setShown(null) }} />}
      {noDir && <div className="ri-uploads muted">Choose a directory first: attached files go there.</div>}
    </div>
  )
}

// Keep the caret in view, in the field and in whatever scrolls around it. Drawing
// the text again loses the browser's own scrolling, and a new empty last line
// gives the caret no box: at the end, the caret is at the bottom of the field.
function reveal(el: HTMLElement, atEnd: boolean) {
  const s = getSelection()
  if (!s?.rangeCount || !el.contains(s.focusNode) || document.activeElement !== el) return
  const caret = () => {
    const r = s.getRangeAt(0).cloneRange()
    r.collapse(false)
    const box = r.getClientRects()[0]
    if (box?.height) return box
    const e = el.getBoundingClientRect()
    return atEnd ? new DOMRect(e.left, e.bottom - 25, 0, 20) : null
  }
  const PAD = 6
  if (atEnd) el.scrollTop = el.scrollHeight
  else {
    const b = caret(), e = el.getBoundingClientRect()
    if (b && b.bottom > e.bottom - PAD) el.scrollTop += b.bottom - e.bottom + PAD
    else if (b && b.top < e.top + PAD) el.scrollTop -= e.top + PAD - b.top
  }
  const b = caret()
  if (!b) return
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight <= p.clientHeight || !/auto|scroll/.test(getComputedStyle(p).overflowY)) continue
    const pb = p.getBoundingClientRect()
    if (b.bottom > pb.bottom - PAD) p.scrollTop += b.bottom - pb.bottom + PAD
    break
  }
}

function endOf(el: HTMLElement): Range {
  const r = document.createRange()
  r.selectNodeContents(el)
  r.collapse(false)
  return r
}

export function Thumbs({ images, sid }: { images?: ImageRef[]; sid?: string }) {
  if (!images?.length) return null
  const src = (im: ImageRef) => media(im.url, sid ? machineOf(sid) : undefined)
  return <div className="thumbs sent">{images.map((im, i) => <a key={i} href={src(im)} target="_blank" rel="noreferrer"><img src={src(im)} alt="" /></a>)}</div>
}
