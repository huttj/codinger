// A select in place of the browser's native one, with the same value, options and change.
// As a native menu: press, drag to an option and release to choose it; a release away from
// the list closes it; a plain click opens the list and keeps it open (pressMenu.ts). A finger
// works the same way. The keys work as on a native select: arrows, Home, End, Enter, Space,
// Escape, Tab and a letter to go to the next option that starts with it.
//
// The list has position: fixed, so a dialog or a panel that scrolls does not cut it. It stays
// inside the select in the DOM, so a popup that closes on a press outside it stays open.
// The button is as wide as its longest option, as a native select is, so it does not change
// size with the value. children: what the button shows in place of the current option.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { pressMenu, pressedClick } from '../pressMenu.ts'
import { ChevronIcon } from './Icons.tsx'

export type SelectOption<T> = { value: T; label: string }

export function Select<T extends string | number>({ value, options, onChange, label, className, pid, title, children }: {
  value: T; options: SelectOption<NoInfer<T>>[]; onChange(v: NoInfer<T>): void; label?: string; className?: string; pid?: string; title?: string; children?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  // The option that the keys or the pointer are on: -1 for none.
  const [active, setActive] = useState(-1)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const at = options.findIndex((o) => o.value === value)
  const cur = options[at]

  const show = (from: number) => { setActive(from); setOpen(true) }
  const close = () => { setOpen(false); setActive(-1) }
  const pick = (o: SelectOption<T>) => { close(); btn.current?.focus(); if (o.value !== value) onChange(o.value) }

  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [open])

  // Put the list under the button (over it when there is more room above), as wide as the
  // button at least, and scroll it to the current option.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const m = menu.current, b = btn.current
      if (!m || !b) return
      const r = b.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight
      m.style.minWidth = `${r.width}px`
      m.style.maxHeight = ''
      const h = m.scrollHeight + 2, below = vh - r.bottom - 8, above = r.top - 8
      const up = h > below && above > below
      const room = Math.max(80, up ? above - 4 : below - 4)
      m.style.maxHeight = `${Math.min(room, 360)}px`
      const w = m.offsetWidth
      const left = Math.max(6, Math.min(r.left, vw - w - 6))
      const top = up ? r.top - 4 - Math.min(h, room, 360) : r.bottom + 4
      m.style.left = `${left}px`
      m.style.top = `${top}px`
      // An ancestor with a transform makes the list fixed to it, not to the window: move by the difference.
      const got = m.getBoundingClientRect()
      if (Math.abs(got.left - left) > 0.5) m.style.left = `${left - (got.left - left)}px`
      if (Math.abs(got.top - top) > 0.5) m.style.top = `${top - (got.top - top)}px`
    }
    place()
    const item = menu.current?.children[Math.max(0, at)] as HTMLElement | undefined
    if (item && menu.current) menu.current.scrollTop = item.offsetTop - (menu.current.clientHeight - item.offsetHeight) / 2
    const scroll = (e: Event) => { if (!menu.current?.contains(e.target as Node)) place() }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', scroll, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', scroll, true) }
  }, [open])

  // Keep the option that the keys are on in view.
  useEffect(() => {
    if (!open || active < 0) return
    const m = menu.current, item = m?.children[active] as HTMLElement | undefined
    if (!m || !item) return
    if (item.offsetTop < m.scrollTop) m.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > m.scrollTop + m.clientHeight) m.scrollTop = item.offsetTop + item.offsetHeight - m.clientHeight
  }, [open, active])

  const press = (e: React.PointerEvent) => {
    if (open) return
    pressMenu(e, { box: box.current, button: '.dropdown-btn', pressed, open: () => show(-1), close })
  }
  const key = (e: React.KeyboardEvent) => {
    const n = options.length
    if (!n) return
    const from = active >= 0 ? active : at
    let next: number | null = null
    switch (e.key) {
      case 'ArrowDown': next = open ? Math.min(n - 1, from + 1) : Math.max(0, at); break
      case 'ArrowUp': next = open ? Math.max(0, from - 1) : Math.max(0, at); break
      case 'Home': if (open) next = 0; break
      case 'End': if (open) next = n - 1; break
      case 'Enter': case ' ':
        if (!open) next = Math.max(0, at)
        else { e.preventDefault(); if (from >= 0) pick(options[from]); else close(); return }
        break
      case 'Escape': if (open) { e.preventDefault(); e.stopPropagation(); close() } return
      case 'Tab': if (open) close(); return
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const c = e.key.toLowerCase()
          for (let i = 1; i <= n; i++) {
            const j = (from + i + n) % n
            if (options[j].label.toLowerCase().startsWith(c)) { next = j; break }
          }
        }
    }
    if (next == null) return
    e.preventDefault()
    if (!open) show(next)
    else setActive(next)
  }

  return (
    <div className={`dropdown${className ? ' ' + className : ''}`} ref={box}>
      <button type="button" ref={btn} className={`dropdown-btn${open ? ' on' : ''}${children ? ' custom' : ''}`} data-pid={pid} title={title}
        aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        onPointerDown={press} onKeyDown={key} onClick={() => { if (!pressedClick(pressed)) { if (open) close(); else show(-1) } }}>
        {children ?? <>
          <span className="dropdown-label">
            {options.map((o, i) => <span key={i} className={i === at ? 'cur' : undefined} aria-hidden={i !== at || undefined}>{o.label}</span>)}
            {!cur && <span className="cur" />}
          </span>
          <ChevronIcon size={11} className="dropdown-caret" />
        </>}
      </button>
      {open && (
        <div className="menu dropdown-menu" role="listbox" aria-label={label} ref={menu}>
          {options.map((o, i) => (
            <button type="button" key={i} role="option" aria-selected={i === at} tabIndex={-1}
              className={[i === at && 'on', i === active && 'hot'].filter(Boolean).join(' ') || undefined}
              onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(i) }}
              onClick={() => pick(o)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
