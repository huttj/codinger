import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronIcon, CommentIcon, XIcon } from './Icons.tsx'

const MAX = 8
const SIDE_KEY = 'lightbox-side'

// One image of the session, and the element it came from in the transcript (if any).
export type Shot = { src: string; el?: HTMLImageElement | null }

// The images that a click shows full size (main.tsx), in replies, sent messages, answers, comments and show_file lines.
export const SHOT_SELECTOR = 'img.ri-img, .user-part .md img, .ask-answer .md img, .user-part .thumbs.sent img, .note-card.sent .md img, .assistant-text img:not(a img), img.media-img'

// The message an image is in: a reply, a sent message, a comment or a media line.
export const messageOf = (el: Element) => el.closest<HTMLElement>('[data-msg], .user-turn, .note-card, .media-line, .rv-decide')

// The images of a session, in the order of its transcript, with the index of the one clicked.
export function shotsAround(img: HTMLImageElement): { items: Shot[]; start: number } {
  const scope = img.closest('.transcript')
  const els = scope ? [...scope.querySelectorAll<HTMLImageElement>(SHOT_SELECTOR)].filter((x) => !x.classList.contains('loading') && x.src) : []
  const start = els.indexOf(img)
  if (start < 0) return { items: [{ src: img.src, el: img }], start: 0 }
  return { items: els.map((el) => ({ src: el.src, el })), start }
}

// An image shown full size, with the other images of the session before and after it. It zooms on
// its own (the page itself does not zoom on a phone, main.tsx): a pinch, a trackpad pinch or the
// mouse wheel zooms at the fingers or the pointer, a drag or a two-finger move on a trackpad moves a
// zoomed image, and a double tap or double-click zooms in or back out. Not zoomed, a drag or a
// sideways two-finger move goes to the image before or after; so do the arrow keys and the arrow
// buttons. A side panel shows the message the image came from; a click on it closes the viewer and
// scrolls to that message. A click outside the image, the X or Escape closes it.
export function Lightbox({ items, start, onClose }: { items: Shot[]; start: number; onClose(): void }) {
  const [i, setI] = useState(Math.min(Math.max(0, start), items.length - 1))
  const [side, setSide] = useState(() => localStorage.getItem(SIDE_KEY) === '1')
  const stage = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const peek = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const idx = useRef(i)
  idx.current = i
  const count = items.length
  // Set by the effect below: the zoom goes back to 1, and a move to the image before (-1) or after (1).
  const reset = useRef(() => {})
  const go = useRef((_d: number) => {})

  useEffect(() => {
    const el = stage.current!, tr = track.current!
    const cur = () => tr.querySelector<HTMLImageElement>('.lb-slide.cur img')
    let s = 1, tx = 0, ty = 0
    const draw = () => {
      const im = cur()
      if (!im) return
      im.style.transform = s > 1 ? `translate(${tx}px, ${ty}px) scale(${s})` : ''
      im.style.cursor = s > 1 ? 'grab' : 'zoom-in'
    }
    reset.current = () => {
      s = 1; tx = ty = 0
      for (const im of tr.querySelectorAll<HTMLImageElement>('img')) { im.style.transform = ''; im.style.cursor = '' }
      draw()
    }
    // Zoom to n with the screen point (px, py) kept in place. The image scales from its top left corner.
    const zoom = (n: number, px: number, py: number) => {
      const im = cur()
      if (!im) return
      n = Math.min(MAX, Math.max(1, n))
      if (n === 1) { s = 1; tx = ty = 0; draw(); return }
      const r = (im.offsetParent as HTMLElement).getBoundingClientRect()
      const lx = px - r.left - im.offsetLeft, ly = py - r.top - im.offsetTop
      tx = lx - n * (lx - tx) / s
      ty = ly - n * (ly - ty) / s
      s = n
      draw()
    }
    const toggle = (px: number, py: number) => zoom(s > 1 ? 1 : 2.5, px, py)

    // The strip: the image before, this one and the one after, side by side. dx moves it sideways.
    let dx = 0, timer = 0
    const place = (animate: boolean) => {
      tr.style.transition = animate ? 'transform .25s cubic-bezier(.2, .7, .3, 1)' : 'none'
      tr.style.transform = `translateX(calc(-100% + ${dx}px))`
    }
    // Past the first or the last image, the strip moves less than the finger.
    const pull = (d: number) => {
      const at = idx.current
      return (d > 0 && at === 0) || (d < 0 && at === count - 1) ? d * .3 : d
    }
    const commit = () => {
      if (!timer) return
      clearTimeout(timer); timer = 0
      const n = pending; pending = -1
      dx = 0
      if (n >= 0) setI(n)
    }
    let pending = -1
    go.current = (d: number) => {
      commit()
      const n = idx.current + d
      const w = el.clientWidth
      if (n < 0 || n >= count) { dx = 0; place(true); return }
      dx = -d * w
      place(true)
      pending = n
      timer = window.setTimeout(commit, 250)
    }
    // After a drag: on to the next image if it went far or fast enough, else back.
    const settle = (v: number) => {
      const w = el.clientWidth
      const d = dx < -w * .2 || (v < -.35 && dx < -20) ? 1 : dx > w * .2 || (v > .35 && dx > 20) ? -1 : 0
      if (d) go.current(d)
      else { dx = 0; place(true) }
    }

    // A trackpad pinch comes as a wheel event with ctrlKey and small steps, and zooms; so does a
    // mouse wheel. A two-finger move on a trackpad moves a zoomed image, or (not zoomed) moves the
    // strip sideways, which settles when the wheel events stop. The browsers do not say which device
    // sent a wheel event: a trackpad has wheelDeltaY = -3 × deltaY (Chrome, Safari), or a sideways
    // part; a mouse wheel in Firefox counts in lines (deltaMode 1).
    let wheelEnd = 0, wheelHold = 0
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const wd = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
      const pad = e.deltaX !== 0 || (wd ? Math.abs(wd + 3 * e.deltaY) < 2 : e.deltaMode === 0)
      if (e.ctrlKey || !pad) { zoom(s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY); return }
      if (s === 1) {
        if (count < 2 || Math.abs(e.deltaX) < Math.abs(e.deltaY) || performance.now() < wheelHold) return
        commit()
        dx = Math.max(-el.clientWidth, Math.min(el.clientWidth, dx + pull(-e.deltaX)))
        place(false)
        clearTimeout(wheelEnd)
        wheelEnd = window.setTimeout(() => {
          const w = el.clientWidth
          if (Math.abs(dx) > w * .15) { go.current(dx < 0 ? 1 : -1); wheelHold = performance.now() + 400 }
          else { dx = 0; place(true) }
        }, 90)
        return
      }
      tx -= e.deltaX; ty -= e.deltaY
      draw()
    }

    const pts = new Map<number, { x: number; y: number }>()
    let moved = false, lastTap = 0, mouse = false, sx = 0, sy = 0
    // A drag that is not zoomed: null until the pointer has moved, then sideways (the strip) or not.
    let swipe: boolean | null = null
    let vt = 0, vx = 0, v = 0
    const onImage = (x: number, y: number) => {
      const im = cur()
      if (!im) return false
      const r = im.getBoundingClientRect()
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    }
    let pinch: { d: number; mx: number; my: number } | null = null
    const span = () => {
      const [a, b] = [...pts.values()]
      return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
    }
    const down = (e: PointerEvent) => {
      if ((e.target as Element).closest('button')) return
      mouse = e.pointerType === 'mouse'
      if (mouse && e.button !== 0) return
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      el.setPointerCapture(e.pointerId)
      if (pts.size === 1) {
        moved = false; swipe = null; sx = e.clientX; sy = e.clientY
        vt = performance.now(); vx = e.clientX; v = 0
        // A strip that still slides stops where it is, under the finger.
        if (timer) commit()
      }
      if (pts.size === 2) { pinch = span(); if (swipe) { swipe = false; dx = 0; place(true) } }
    }
    const move = (e: PointerEvent) => {
      const p = pts.get(e.pointerId)
      if (!p) return
      const mx = e.clientX - p.x, my = e.clientY - p.y
      p.x = e.clientX; p.y = e.clientY
      moved = moved || pts.size > 1 || Math.hypot(e.clientX - sx, e.clientY - sy) > 6
      if (pts.size === 2 && pinch) {
        const now = span()
        tx += now.mx - pinch.mx; ty += now.my - pinch.my
        zoom(s * now.d / pinch.d, now.mx, now.my)
        pinch = now
      } else if (pts.size === 1 && s > 1) {
        tx += mx; ty += my
        draw()
      } else if (pts.size === 1 && count > 1) {
        if (swipe === null && moved) swipe = Math.abs(e.clientX - sx) > Math.abs(e.clientY - sy)
        if (!swipe) return
        const t = performance.now()
        if (t - vt > 0) { v = .6 * v + .4 * (e.clientX - vx) / (t - vt); vt = t; vx = e.clientX }
        dx = pull(e.clientX - sx)
        el.classList.add('dragging')
        place(false)
      }
    }
    const up = (e: PointerEvent) => {
      if (!pts.delete(e.pointerId)) return
      if (pts.size < 2) pinch = null
      if (pts.size) return
      el.classList.remove('dragging')
      if (swipe) { swipe = null; settle(performance.now() - vt > 120 ? 0 : v); return }
      if (moved) return
      const hit = onImage(e.clientX, e.clientY)
      if (mouse) { if (!hit) close.current(); return }
      // A tap: two in a short time zoom, one outside the image closes it.
      const t = performance.now()
      if (t - lastTap < 300) { lastTap = 0; toggle(e.clientX, e.clientY); return }
      lastTap = t
      if (!hit && s === 1) setTimeout(() => { if (lastTap === t) close.current() }, 300)
    }
    const dbl = (e: MouseEvent) => { if (mouse && onImage(e.clientX, e.clientY)) toggle(e.clientX, e.clientY) }
    // The arrow keys go to the image before or after, also while a text field has the focus.
    // Escape closes only the viewer: a dialog or a field under it does not get the key.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current(); return }
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault(); e.stopPropagation()
      go.current(e.key === 'ArrowLeft' ? -1 : 1)
    }
    const resize = () => { if (!timer) { dx = 0; place(false) } }

    place(false)
    draw()
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('dblclick', dbl)
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', resize)
    return () => {
      clearTimeout(timer); clearTimeout(wheelEnd)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('dblclick', dbl)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', resize)
    }
  }, [count])

  // A new image in the middle: the strip goes back to the middle at once, with no zoom. The
  // slides keep their keys, so the image that slid in stays in place and does not load again.
  useLayoutEffect(() => {
    const tr = track.current!
    tr.style.transition = 'none'
    tr.style.transform = 'translateX(-100%)'
    reset.current()
  }, [i])

  // The message in the side panel: a copy of it from the transcript, not live.
  const shot = items[i]
  const root = shot.el?.isConnected ? messageOf(shot.el) : null
  useLayoutEffect(() => {
    const box = peek.current
    if (!box) return
    if (!root) { box.replaceChildren(); return }
    const copy = root.cloneNode(true) as HTMLElement
    copy.classList.remove('lb-flash')
    for (const x of copy.querySelectorAll('[id]')) x.removeAttribute('id')
    for (const x of copy.querySelectorAll<HTMLImageElement>('img')) {
      x.removeAttribute('loading')
      if (x.src === shot.src) x.classList.add('lb-here')
    }
    box.replaceChildren(copy)
    box.scrollTop = 0
    box.querySelector('.lb-here')?.scrollIntoView({ block: 'nearest' })
  }, [i, side, root])

  const toggleSide = () => {
    localStorage.setItem(SIDE_KEY, side ? '0' : '1')
    setSide(!side)
  }
  // Close, and show the image where it is in its message, which flashes once.
  const jump = () => {
    const el = shot.el?.isConnected ? shot.el
      : [...document.querySelectorAll<HTMLImageElement>(`.transcript :is(${SHOT_SELECTOR})`)].find((x) => x.src === shot.src)
    onClose()
    if (!el) return
    for (let d: HTMLDetailsElement | null | undefined = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const m = messageOf(el) ?? el
    m.classList.remove('lb-flash')
    void m.offsetWidth
    m.classList.add('lb-flash')
    setTimeout(() => m.classList.remove('lb-flash'), 1800)
  }
  const from = !root ? '' : root.matches('.user-turn') ? 'Your message' : root.matches('.note-card') ? 'Comment' : 'Agent message'

  return (
    <div className={`lightbox${side ? ' side' : ''}`}>
      <div className="lb-stage" ref={stage}>
        <div className="lb-track" ref={track}>
          {[i - 1, i, i + 1].map((k) => (
            <div key={k} className={`lb-slide${k === i ? ' cur' : ''}`}>
              {items[k] && <img src={items[k].src} alt="" draggable={false} />}
            </div>
          ))}
        </div>
        {count > 1 && <>
          {i > 0 && <button className="lb-nav prev" aria-label="Image before" onClick={() => go.current(-1)}><ChevronIcon size={22} /></button>}
          {i < count - 1 && <button className="lb-nav next" aria-label="Image after" onClick={() => go.current(1)}><ChevronIcon size={22} /></button>}
          <div className="lb-count">{i + 1} / {count}</div>
        </>}
        <div className="lb-tools">
          <button className={`lb-btn${side ? ' on' : ''}`} aria-pressed={side} aria-label="Show the message" data-tip={side ? 'Hide the message' : 'Show the message'} onClick={toggleSide}><CommentIcon size={18} /></button>
          <button className="lb-btn" aria-label="Close" onClick={onClose}><XIcon size={20} /></button>
        </div>
      </div>
      {side && (
        <div className="lb-side" role="button" tabIndex={0} aria-label="Go to the message" onClick={jump} onKeyDown={(e) => { if (e.key === 'Enter') jump() }}>
          <div className="lb-side-head">
            <span>{from || 'No message'}</span>
            {root && <span className="lb-go">Go to message <ChevronIcon size={11} /></span>}
          </div>
          {root ? <div className="lb-peek" ref={peek} /> : <div className="lb-none muted">This image is not in a message of the transcript.</div>}
        </div>
      )}
    </div>
  )
}
