// A drag on the head of a column at the side moves the column to the other side. The column follows
// the pointer; past the middle, the part beside it slides to its place for the other side, so the
// column has a place to land, and a release there calls swap(). The chat beside an artifact
// (ArtifactChat.tsx) uses it.
//
// col: the column. other: the part beside it. split: the splitter between them, if any (it hides
// during the drag). right: the column is at the right now. The drag starts only on the head itself,
// not on its buttons, links or menus, and not where the column takes all the width.
// React must not set transform on col or other: the drag sets it on their style.

import type React from 'react'

export function dragToSide(e: React.PointerEvent<HTMLElement>, o: { col: HTMLElement | null; other: HTMLElement | null; split?: HTMLElement | null; right: boolean; swap(): void }) {
  if (e.button !== 0 || (e.target as Element).closest('button, a, input, textarea, .menu')) return
  const { col, other, split } = o
  const body = col?.parentElement
  if (!col || !other || !body) return
  const room = body.clientWidth - col.offsetWidth
  if (room < 40) return
  e.preventDefault()
  // The page can be a frame: without the capture, it takes the pointer's events.
  const head = e.currentTarget
  head.setPointerCapture(e.pointerId)
  const lo = o.right ? -room : 0, hi = o.right ? 0 : room
  // How far the other part goes: the width of the column and the splitter.
  const shift = body.clientWidth - other.offsetWidth
  let dx = 0, moved = false, land = false
  const move = (p: PointerEvent) => {
    if (p.pointerId !== e.pointerId) return
    dx = Math.min(hi, Math.max(lo, p.clientX - e.clientX))
    if (!moved && Math.abs(dx) < 4) return
    if (!moved) {
      moved = true
      col.classList.add('moving')
      body.style.overflow = 'hidden'
      if (split) split.style.visibility = 'hidden'
    }
    col.style.transform = `translateX(${dx}px)`
    const over = Math.abs(dx) > room / 2
    if (over === land) return
    land = over
    other.style.transition = 'transform .18s ease'
    other.style.transform = over ? `translateX(${o.right ? shift : -shift}px)` : ''
  }
  const end = (p: PointerEvent) => {
    if (p.pointerId !== e.pointerId) return
    head.removeEventListener('pointermove', move)
    head.removeEventListener('pointerup', end)
    head.removeEventListener('pointercancel', end)
    // The new layout puts each part where it slid to, in the same frame.
    col.classList.remove('moving')
    col.style.transform = ''
    other.style.transition = ''
    other.style.transform = ''
    body.style.overflow = ''
    if (split) split.style.visibility = ''
    if (moved && p.type === 'pointerup' && land) o.swap()
  }
  head.addEventListener('pointermove', move)
  head.addEventListener('pointerup', end)
  head.addEventListener('pointercancel', end)
}
