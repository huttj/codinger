// A field that filters a list to one session: it shows the session with its critter, and what you type
// finds the sessions whose name has each word. An empty value is all sessions. The list shows them in the
// order the caller gives. Arrows and Enter pick, Escape closes the list; the X takes the choice away.

import { useEffect, useRef, useState } from 'react'
import type { SessionMeta } from '../../../shared/types.ts'
import { fatigue } from '../util.ts'
import { FarMark } from './FarMark.tsx'
import { Mascot } from './Mascot.tsx'
import { XIcon } from './Icons.tsx'

// s: none when the session is gone; then title says so.
export type SessionChoice = { id: string; title: string; s?: SessionMeta; n: number }

const Face = ({ s }: { s?: SessionMeta }) => s ? <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={18} child={!!s.parentId} /> : <span className="sf-nobody" />

export function SessionFilter({ value, choices, onChange }: { value: string; choices: SessionChoice[]; onChange(id: string): void }) {
  // What you typed; null while you do not type, so the field shows the choice.
  const [q, setQ] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const cur = choices.find((c) => c.id === value)
  const words = (q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const found = choices.filter((c) => words.every((w) => c.title.toLowerCase().includes(w)))
  // "All" is first, except while you type.
  const lines: (SessionChoice | null)[] = words.length ? found : [null, ...found]
  const mark = Math.min(at, lines.length - 1)
  useEffect(() => { if (open) list.current?.querySelector('.hot')?.scrollIntoView({ block: 'nearest' }) }, [open, mark, q])
  const show = () => { if (open) return; setAt(Math.max(0, lines.findIndex((c) => (c?.id ?? '') === value))); setOpen(true) }
  const close = () => { setOpen(false); setQ(null) }
  const pick = (c: SessionChoice | null) => { onChange(c?.id ?? ''); close(); field.current?.blur() }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) show()
      else if (lines.length) setAt((mark + (e.key === 'ArrowDown' ? 1 : -1) + lines.length) % lines.length)
    } else if (e.key === 'Enter' && open) { e.preventDefault(); if (mark >= 0) pick(lines[mark]) }
    // The dialog around it stays open (escape.ts).
    else if (e.key === 'Escape' && open) { e.preventDefault(); close(); field.current?.blur() }
  }
  return (
    <div className="session-filter" data-pid="session-filter">
      {q === null && cur && <Face s={cur.s} />}
      <input ref={field} role="combobox" aria-label="Filter by session" aria-expanded={open} placeholder={cur ? cur.title : 'All'} value={q ?? cur?.title ?? ''}
        onFocus={(e) => { e.target.select(); show() }} onClick={show} onBlur={close} onKeyDown={key}
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true) }} />
      {cur && <button className="icon-btn" aria-label="Show all sessions" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(null)}><XIcon size={12} /></button>}
      {open && (
        <div ref={list} className="menu sf-menu" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {!lines.length && <div className="muted sf-none">No session with tasks has that name.</div>}
          {lines.map((c, i) => (
            <button key={c?.id ?? ''} type="button" role="option" tabIndex={-1} aria-selected={(c?.id ?? '') === value} className={`${(c?.id ?? '') === value ? 'on' : ''}${i === mark ? ' hot' : ''}`}
              onPointerMove={() => { if (i !== mark) setAt(i) }} onClick={() => pick(c)}>
              {c ? <><Face s={c.s} /><span className="sf-title">{c.title}</span><FarMark id={c.id} /><span className="sf-n">{c.n}</span></> : <><span className="sf-nobody" /><span className="sf-title">All</span></>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
