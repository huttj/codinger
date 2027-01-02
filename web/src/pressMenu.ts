// Press, drag to an item and release to choose it, as in a native menu. A press opens the
// menu; a release over an item clicks it, a release away from the menu closes it, and a
// release on the button keeps it open, so a plain click works as before. A finger works the
// same way: the browser keeps a touch's events on the button it started on, so the item is
// the element under the point, and it takes the hover colour (.hot) while the finger is on it.
//
// box: the element with the button and the menu. button: a selector for the button.
// pressed: true from the press until the click that follows a release on the button; the
// button's click handler drops that click (see pressedClick).

import type React from 'react'

export function pressMenu(e: React.PointerEvent, o: { box: HTMLElement | null; button: string; pressed: { current: boolean }; open(): void; close(): void }) {
  if (e.button !== 0) return
  o.pressed.current = true
  o.open()
  let hot: Element | null = null
  const under = (p: PointerEvent) => document.elementFromPoint(p.clientX, p.clientY)
  const itemAt = (p: PointerEvent) => {
    const item = under(p)?.closest('.menu :is(button, a)') ?? null
    return item && o.box?.contains(item) ? item : null
  }
  const move = (p: PointerEvent) => {
    if (p.pointerId !== e.pointerId) return
    const item = itemAt(p)
    if (item === hot) return
    hot?.classList.remove('hot')
    item?.classList.add('hot')
    hot = item
  }
  const end = (u: PointerEvent) => {
    if (u.pointerId !== e.pointerId) return
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    hot?.classList.remove('hot')
    // A scroll took the touch: leave the menu open, as after a tap.
    if (u.type === 'pointercancel') { o.pressed.current = false; return }
    const t = under(u)
    if (t && o.box?.contains(t)) {
      // On the button, its own click follows and clears pressed.
      if (t.closest(o.button)) return
      o.pressed.current = false
      const item = t.closest('.menu :is(button, a)')
      if (item instanceof HTMLElement) {
        item.click()
        // The browser can send a click of its own after the release: drop it.
        const eat = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault() }
        window.addEventListener('click', eat, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', eat, true), 300)
      }
      return
    }
    o.pressed.current = false
    o.close()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

// For the button's click handler: true if the click ends a press that opened the menu, so
// the menu stays open.
export function pressedClick(pressed: { current: boolean }) {
  if (!pressed.current) return false
  pressed.current = false
  return true
}
