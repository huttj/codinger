// Which sound an action makes: what it changed on the page decides, not what was pressed. So ⌘K, a click
// on Search and a menu item that opens a dialog all sound like a dialog that appears. Just before an
// action and just after it, this compares what is open, and how the thing you pressed looks.

import { draftsOf, state } from './store.ts'
import { isReaction } from '../../shared/emoji.ts'
import type { Gesture } from './cuelume.ts'

const DIALOGS = '.modal-back, .lightbox'
const POPUPS = '.menu, .dir-menu, .ack-pop, .emoji-picker, .emoji-tone-pop, .blockers-pop, .bi-files-pop, .publish-pop, .mail-pop'
const CONTROL = 'button, summary, a[href], [role=button], [role=tab], [role=option], [role=menuitem], .row, .file-row, .group-head, .tool-line'

type Before = {
  session: string
  dialogs: Element[]; popups: Element[]; panel: boolean; side: boolean; reactions: number
  el: HTMLElement | null; box: HTMLElement | null; height: number; on: boolean | null
}

const all = (sel: string) => [...document.querySelectorAll(sel)]
const reactions = () => draftsOf(state.selected).filter((d) => d.kind === 'note' && isReaction(d.text)).length
// The sidebar shows: on a phone it covers the page, on a wide screen it can be hidden.
const sideShown = () => {
  const app = document.querySelector('.app')
  return !!app && (matchMedia('(max-width: 720px)').matches ? app.classList.contains('side-open') : !app.classList.contains('side-hidden'))
}
// Pressed in, or chosen; null: a control that has no such state.
function isOn(el: Element): boolean | null {
  const a = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-selected')
  return a != null ? a === 'true' : el.classList.contains('on') || el.classList.contains('active') || null
}

export function look(target: EventTarget | null): Before {
  const el = (target as Element | null)?.closest?.<HTMLElement>(CONTROL) ?? null
  // What a control opens is next to it, in the same box.
  const box = el && (el.closest<HTMLElement>('details') ?? el.parentElement)
  return {
    session: state.selected, dialogs: all(DIALOGS), popups: all(POPUPS), panel: !!document.querySelector('.side-panel'), side: sideShown(), reactions: reactions(),
    el, box, height: box?.offsetHeight ?? 0, on: el && isOn(el),
  }
}

// press: the action is a whole press of a control; otherwise only what opened or closed counts.
// enter: it was the Enter key, which picks the item of a menu that the arrow keys are on.
export function soundOf(b: Before, press: boolean, enter = false): Gesture | 'none' | undefined {
  const opened = (was: Element[], sel: string) => all(sel).some((e) => !was.includes(e))
  const closed = (was: Element[]) => was.some((e) => !e.isConnected)
  if (reactions() > b.reactions) return 'react'
  if (opened(b.dialogs, DIALOGS)) return 'dialogIn'
  // Another session: one page turns, also when its side panel or the dialog you chose it in opens or closes.
  if (state.selected !== b.session && state.selected) return 'turn'
  if (closed(b.dialogs)) return 'dialogOut'
  if (opened(b.popups, POPUPS)) return 'menu'
  const panel = !!document.querySelector('.side-panel'), side = sideShown()
  if ((panel && !b.panel) || (side && !b.side)) return 'slideIn'
  if ((!panel && b.panel) || (!side && b.side)) return 'slideOut'
  // You picked an item of the menu: you feel the item. A menu that only goes is silent.
  if (closed(b.popups)) return enter || b.popups.some((e) => !e.isConnected && b.el && e.contains(b.el)) ? 'pick' : 'none'
  if (!press || !b.el) return
  // A control that the press took away, or that now belongs to something else.
  if (!b.el.isConnected) return 'tap'
  const grew = b.box?.isConnected ? b.box.offsetHeight - b.height : 0
  if (Math.abs(grew) > 12) return grew > 0 ? 'expand' : 'collapse'
  const on = isOn(b.el)
  if (on && b.on) return 'dull'
  if (on) return 'press'
  if (b.on) return 'release'
  return 'tap'
}
