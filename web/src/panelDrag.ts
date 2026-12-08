// A drag on the tab row of the panel beside a session (SidePanel.tsx) swaps the panel and the
// conversation, size for size, as the swap button does. Nothing in the page moves or changes size
// during the drag: a phantom (.panel-ghost, a small copy of the panel, with no frames in it, so that
// no page loads again) follows the pointer. The copy is laid out small (CSS zoom), not drawn full
// size and scaled, so the browser paints a small layer once and only moves it (.panel-ghost-box) by its tab row, and the conversation's place shows
// as the drop area (.panel-drop), which lights up (on) while the pointer is over it. A release there
// swaps them at once. A smaller drop area at the far end of the conversation (.panel-drop.far) moves
// the panel to that side at its own size, and the conversation to the panel's side at its own size;
// while it is lit, it shows the panel's place there. While one area is lit, the other hides. A release elsewhere leaves them as they were.
// All are fixed to the window, outside the page's layout.
//
// col: the panel. other: the conversation.

import type React from 'react'

export function dragSwap(e: React.PointerEvent<HTMLElement>, o: { col: HTMLElement | null; other: HTMLElement | null; swap(): void; across(): void }) {
  if (e.button !== 0 || (e.target as Element).closest('button, a, input, textarea, .menu')) return
  const { col, other } = o
  if (!col || !other || other.offsetWidth < 40) return
  e.preventDefault()
  const head = e.currentTarget
  head.setPointerCapture(e.pointerId)
  const c = other.getBoundingClientRect()
  const box = (cls: string, r: { left: number; top: number; width: number; height: number }) => {
    const el = document.createElement('div')
    el.className = cls
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
    return el
  }
  const r = col.getBoundingClientRect()
  // The far end: the side of the conversation away from the panel.
  const farLeft = r.left > c.left
  const FAR = Math.min(72, c.width / 4)
  const farBox = { left: farLeft ? c.left : c.right - FAR, top: c.top, width: FAR, height: c.height }
  const place = { left: farLeft ? c.left : c.right - r.width, top: c.top, width: r.width, height: c.height }
  const drop = box('panel-drop', { ...c.toJSON(), left: farLeft ? c.left + FAR : c.left, width: c.width - FAR })
  const far = box('panel-drop far', farBox)
  const scale = Math.min(0.5, 220 / r.width)
  // Made when the drag starts, not on a click.
  const copy = () => {
    const g = col.cloneNode(true) as HTMLElement
    for (const f of g.querySelectorAll('iframe, video, audio')) f.replaceWith(document.createElement('div'))
    for (const x of g.querySelectorAll('[id]')) x.removeAttribute('id')
    g.removeAttribute('data-pid')
    g.classList.add('panel-ghost')
    Object.assign(g.style, { width: `${r.width}px`, height: `${r.height}px`, zoom: String(scale) })
    const b = document.createElement('div')
    b.className = 'panel-ghost-box'
    b.setAttribute('aria-hidden', 'true')
    Object.assign(b.style, { width: `${r.width * scale}px`, height: `${r.height * scale}px` })
    b.append(g)
    return b
  }
  let ghost: HTMLElement | null = null
  // Where the pointer holds the copy: the same place of its tab row as on the panel.
  const hold = [(e.clientX - r.left) * scale, (e.clientY - r.top) * scale]
  let moved = false, on: 'swap' | 'across' | null = null
  // Chrome sends pointer moves once for each frame. The drop areas change only when the lit one changes.
  const move = (p: PointerEvent) => {
    if (p.pointerId !== e.pointerId) return
    if (!moved && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) < 4) return
    if (!moved) {
      moved = true
      ghost = copy()
      col.classList.add('moving')
      document.body.append(drop, far, ghost)
    }
    draw(p)
  }
  const draw = (p: PointerEvent) => {
    if (!ghost) return
    ghost.style.transform = `translate(${p.clientX - hold[0]}px, ${p.clientY - hold[1]}px)`
    const inC = p.clientX >= c.left && p.clientX <= c.right && p.clientY >= c.top && p.clientY <= c.bottom
    const was = on
    on = !inC ? null : p.clientX >= farBox.left && p.clientX <= farBox.left + FAR ? 'across' : 'swap'
    if (on === was) return
    drop.classList.toggle('on', on === 'swap')
    far.classList.toggle('on', on === 'across')
    // While one is lit, the other hides.
    drop.classList.toggle('gone', on === 'across')
    far.classList.toggle('gone', on === 'swap')
    const fb = on === 'across' ? place : farBox
    Object.assign(far.style, { left: `${fb.left}px`, width: `${fb.width}px` })
  }
  const end = (p: PointerEvent) => {
    if (p.pointerId !== e.pointerId) return
    head.removeEventListener('pointermove', move)
    head.removeEventListener('pointerup', end)
    head.removeEventListener('pointercancel', end)
    head.removeEventListener('lostpointercapture', end)
    col.classList.remove('moving')
    drop.remove()
    far.remove()
    ghost?.remove()
    if (moved && on && p.type === 'pointerup') { if (on === 'swap') o.swap(); else o.across() }
  }
  head.addEventListener('pointermove', move)
  head.addEventListener('pointerup', end)
  head.addEventListener('pointercancel', end)
  head.addEventListener('lostpointercapture', end)
}
