// A drag handle that resizes the panel before (or after) it. Widths persist.

import { useState } from 'react'

// The key can change (a width for each session). A key with no width yet has the initial width.
export function useWidth(key: string, initial: number): [number, (w: number) => void] {
  const read = () => Number(localStorage.getItem(`codinger.w.${key}`)) || initial
  const [s, setS] = useState(() => ({ key, w: read() }))
  const w = s.key === key ? s.w : read()
  return [w, (n) => {
    setS({ key, w: n })
    localStorage.setItem(`codinger.w.${key}`, String(Math.round(n)))
  }]
}

// reverse: the panel is after the handle (on its right), so dragging left widens it.
// onClick: a click that does not drag calls it (and a double-click no longer resets the width,
// as its first click would already call it).
// vertical: the handle is a line across, and resizes a height (width is then the height).
type Props = { width: number; setWidth(w: number): void; min: number; max: number; initial: number; reverse?: boolean; vertical?: boolean; onClick?(): void; tip?: string }

export function Splitter({ width, setWidth, min, max, initial, reverse, vertical, onClick, tip }: Props) {
  const at = (e: { clientX: number; clientY: number }) => vertical ? e.clientY : e.clientX
  return (
    <div
      className={vertical ? 'splitter splitter-v' : 'splitter'}
      title={tip ?? 'Drag to resize · double-click to reset'}
      onDoubleClick={onClick ? undefined : () => setWidth(initial)}
      onPointerDown={(e) => {
        e.preventDefault()
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        const x0 = at(e), w0 = width
        let dragged = false
        document.body.classList.add(vertical ? 'resizing-v' : 'resizing')
        const move = (ev: PointerEvent) => {
          if (Math.abs(at(ev) - x0) > 3) dragged = true
          if (dragged) setWidth(Math.max(min, Math.min(max, w0 + (at(ev) - x0) * (reverse ? -1 : 1))))
        }
        const up = () => {
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
          document.body.classList.remove('resizing', 'resizing-v')
          if (!dragged) onClick?.()
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
      }}
    />
  )
}

// The thin strip that takes the place of a pane you hid with a click on its splitter: a click on it
// shows the pane again. side: where the hidden pane was ('left': the strip has its line on its right).
// Every pane that hides works this way: the sidebar (main.tsx), the panel beside a session
// (SessionView.tsx), the list of files (FileBrowser.tsx), the list of artifacts (Artifacts.tsx).
export function Reveal({ side, label, onClick, pid }: { side: 'left' | 'right'; label: string; onClick(): void; pid?: string }) {
  return (
    <button className={`pane-reveal ${side}`} aria-label={label} data-pid={pid} onClick={onClick}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={side === 'left' ? 'm9 18 6-6-6-6' : 'm15 18-6-6 6-6'} />
      </svg>
    </button>
  )
}
