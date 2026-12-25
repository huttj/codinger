// Tooltips that show quickly, for any element with a data-tip attribute. The
// browser's own (title) waits about a second and can't be styled; this one
// waits a moment, sits below the element (above it near the bottom of the
// window) and stays inside the window. In a dialog it sits just right of what the row
// shows, if it fits there. In the sidebar it sits to the right of
// the element, over the page, so it covers none of the list (data-tip-at="right"
// puts it just right of the element instead). A title becomes a data-tip the first
// time the pointer is on it, so the browser's own never shows; React sets the
// title again only when it changes, and then it moves over again.
//
// A click hides the tip, and it does not show again until the pointer leaves the element and
// comes back to it.
//
// On a touch screen there is no hover. A finger that holds still on an element
// shows its tip, and the click when the finger lets go is dropped. A tap shows
// the tip only on an element that does nothing on a tap. On an element with data-tip-touch (a
// critter in the sidebar, which shows only a face) any touch shows the tip at once, and a tap
// still does what a click does. A tip from a touch sits above the element, clear of the finger.
//
// A link of a kind with a preview (linkpreview.ts) shows a card in the tip: a pointer on it, or a
// finger that holds still on it; a tap opens the link. The card sits just above the link, over
// text already read, or below it when there is no room above.

import { loadMore, loadPreview, previewCard, previewLink, startPrefetch, withMore } from './linkpreview.ts'
import type { LinkPreview, PreviewMore } from '../../shared/linkpreview.ts'

const DELAY = 200
const HOLD = 500
const CLICKABLE = 'button, a[href], [role="button"], input, select, textarea, label, summary'

// Places the tip that shows again, at its element's place now: an element that moves under the
// pointer (a drag) calls it, so the tip goes with the element and stays in the window.
let replace = () => {}
export const moveTip = () => replace()

export function initTooltips() {
  const tip = document.createElement('div')
  tip.className = 'tip'
  tip.setAttribute('role', 'tooltip')
  document.body.appendChild(tip)
  let target: HTMLElement | null = null
  let timer = 0
  // The element a click hid the tip of: no tip for it until the pointer goes to another element.
  let quiet: HTMLElement | null = null

  const hide = () => { clearTimeout(timer); target = null; tip.classList.remove('on') }
  const show = (el: HTMLElement, touch = false) => {
    if (previewLink(el) === el) {
      const url = (el as HTMLAnchorElement).href
      // The card, and its rows that load only when it shows (undefined: they have not come yet).
      let base: LinkPreview | null = null, baseOld = false, rows: PreviewMore | null | undefined, asked = false
      const draw = () => {
        if (!base || target !== el || !el.isConnected) return
        const card = previewCard(withMore(base, rows), url, (empty) => empty ? hide() : placeCard(el), baseOld)
        if (!card) return
        tip.replaceChildren(card)
        tip.classList.add('on', 'card')
        placeCard(el)
      }
      const put = (p: LinkPreview | null, old: boolean) => {
        if (!p || target !== el || !el.isConnected) return
        base = p
        baseOld = old
        draw()
        if (!p.more?.length || asked) return
        asked = true
        const got = (r: PreviewMore | null) => { rows = r; draw() }
        void loadMore(url, (r) => { if (r) got(r) }).then(({ preview }) => got(preview))
      }
      // An old card shows at once; the new one takes its place. With no new one, the old one stays, without its refresh icon.
      return void loadPreview(url, (p) => {
        if (target !== el) return
        if (p) put(p, false)
        else tip.querySelector('.lc-refresh')?.remove()
      }).then(({ preview, old }) => put(preview, old))
    }
    const text = el.dataset.tip
    if (!text || !el.isConnected) return
    tip.textContent = text
    tip.classList.remove('card')
    tip.classList.add('on')
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect()
    if (touch && r.top - 6 - t.height >= 6) {
      tip.style.left = `${Math.max(6, Math.min(r.left + r.width / 2 - t.width / 2, innerWidth - t.width - 6))}px`
      tip.style.top = `${r.top - 6 - t.height}px`
      return
    }
    // data-tip-at="right": just right of the element itself (a critter in the sidebar, small and far from the page).
    const near = el.dataset.tipAt === 'right' ? r.right + 6 : null
    const side = el.closest('.sidebar')?.getBoundingClientRect()
    const x = near ?? (side ? side.right + 8 : null)
    if (x != null && x + t.width < innerWidth - 6) {
      tip.style.left = `${x}px`
      tip.style.top = `${Math.max(6, Math.min(r.top + r.height / 2 - t.height / 2, innerHeight - t.height - 6))}px`
      return
    }
    // In a dialog, a row (a label with its control) is as wide as the dialog: the tip goes just
    // right of what the row shows, so it covers none of the rows above and below it.
    const box = el.closest('.modal')?.getBoundingClientRect()
    if (box) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const end = Math.min(r.right, range.getBoundingClientRect().right) + 12
      if (end + t.width < Math.min(box.right, innerWidth) - 6) {
        tip.style.left = `${end}px`
        tip.style.top = `${Math.max(6, Math.min(r.top + r.height / 2 - t.height / 2, innerHeight - t.height - 6))}px`
        return
      }
    }
    const left = Math.max(6, Math.min(r.left + r.width / 2 - t.width / 2, innerWidth - t.width - 6))
    const below = r.bottom + 6 + t.height < innerHeight - 6
    tip.style.left = `${left}px`
    tip.style.top = `${below ? r.bottom + 6 : r.top - 6 - t.height}px`
  }

  // A preview card: next to the link, above it (the lines above are read already, and a finger on
  // the link does not cover it), or below it when there is no room above.
  // The pointer can move onto the card (its button); the card's edge toward the link fills the gap
  // between them (.tip.card::after), so the move does not leave the card.
  const placeCard = (el: HTMLElement) => {
    const r = el.getClientRects()[0] ?? el.getBoundingClientRect(), t = tip.getBoundingClientRect()
    const above = r.top - 6 - t.height >= 6
    tip.style.left = `${Math.max(6, Math.min(r.left, innerWidth - t.width - 6))}px`
    tip.style.top = `${above ? r.top - 6 - t.height : r.bottom + 6}px`
    tip.classList.toggle('below', !above)
  }

  // The element with a tip at the target, if any. Its title moves over to data-tip.
  const tipped = (at: EventTarget | null, touch = false) => {
    const link = previewLink(at as Element | null)
    if (link) return link
    // A select (Select.tsx) with its list open shows no tip over the list. A finger on a select
    // can drag to an option: a hold there shows no tip, as a tip from a hold drops the next click.
    const sel = (at as Element | null)?.closest?.('.dropdown')
    if (sel && (touch || sel.querySelector('.dropdown-menu'))) return null
    const el = (at as Element | null)?.closest?.('[data-tip], [title]') as HTMLElement | null
    const title = el?.getAttribute('title')
    if (el && title) {
      el.dataset.tip = title
      el.removeAttribute('title')
      // An icon-only button keeps a name for screen readers.
      if (!el.getAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', title)
    }
    return el
  }

  // A touch: the time of the last one (the browser sends a mouseover after a tap), and the
  // tip a hold showed, whose click goes nowhere.
  let touchAt = 0, held: HTMLElement | null = null, start: { x: number; y: number } | null = null
  document.addEventListener('touchstart', (e) => {
    touchAt = Date.now()
    // A touch on a card that shows (its button) keeps it.
    if (tip.contains(e.target as Node) && tip.classList.contains('on')) { held = null; return }
    hide()
    held = null
    const el = e.touches.length === 1 ? tipped(e.target, true) : null
    if (!el) { start = null; return }
    target = el
    // iOS shows its own menu for a link that a finger holds; a link with a card shows the card.
    if (previewLink(el) === el) el.style.setProperty('-webkit-touch-callout', 'none')
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    if (el.hasAttribute('data-tip-touch')) { show(el, true); return }
    // A hold that drags a row in the sidebar shows no tip.
    timer = window.setTimeout(() => { if (!document.body.classList.contains('sorting')) { held = el; show(el, true) } }, HOLD)
  }, { passive: true })
  document.addEventListener('touchmove', (e) => {
    if (start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 10) { start = null; hide() }
  }, { passive: true })
  document.addEventListener('touchend', (e) => {
    touchAt = Date.now()
    clearTimeout(timer)
    const el = target
    if (held || !el || !start) return
    start = null
    if (el.hasAttribute('data-tip-touch')) return
    if (!(e.target as Element).closest?.(CLICKABLE) && getComputedStyle(e.target as Element).cursor !== 'pointer') show(el, true)
    else target = null
  })
  document.addEventListener('touchcancel', () => { start = null; hide() })
  document.addEventListener('click', (e) => {
    if (!held || Date.now() - touchAt > 1000) return
    held = null
    e.preventDefault()
    e.stopPropagation()
  }, true)

  document.addEventListener('mouseover', (e) => {
    if (Date.now() - touchAt < 1000) return
    if (tip.contains(e.target as Node)) return
    const el = tipped(e.target)
    if (el && el === quiet) return
    quiet = null
    if (el === target) return
    hide()
    if (!el) return
    target = el
    timer = window.setTimeout(() => show(el), DELAY)
  })
  replace = () => { if (target && tip.classList.contains('on')) show(target) }
  // Text that changes under the pointer (a countdown, a click that cycles) shows at once.
  new MutationObserver(() => replace())
    .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-tip'] })
  document.addEventListener('scroll', hide, true)
  // A press on a select opens its list, which the tip would cover.
  document.addEventListener('pointerdown', (e) => { if ((e.target as Element).closest?.('.dropdown')) hide() }, true)
  // A press with a mouse or a pen hides the tip of the element under it, also one that waits to show.
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || tip.contains(e.target as Node)) return
    const el = tipped(e.target)
    if (!el) return
    quiet = el
    hide()
  }, true)
  // The pointer leaves that element (also into a frame, which sends no mouseover here): its tip can show again.
  document.addEventListener('mouseout', (e) => {
    if (quiet && !quiet.contains(e.relatedTarget as Node | null)) quiet = null
  })
  startPrefetch()
  window.addEventListener('blur', hide)
}
