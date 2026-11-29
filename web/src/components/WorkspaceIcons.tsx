// A workspace's icon, and the popup that picks one. The suggested icons (shared/wsicons.ts) are in
// the bundle; every Lucide icon, with its search words, is in shared/lucide.json, which the page
// fetches the first time it needs it: for the picker, or for an icon that is not a suggested one.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WS_ICONS, WS_ICON_NAMES } from '../../../shared/wsicons.ts'
import lucideUrl from '../../../shared/lucide.json?url'

// name → [the inside of its SVG, its search words]
type All = Record<string, [string, string]>
let all: All | null = null
let loading: Promise<All> | null = null
const listeners = new Set<() => void>()
function loadAll(): Promise<All> {
  return loading ??= fetch(lucideUrl).then((r) => r.json()).then((x: All) => { all = x; for (const l of listeners) l(); return x })
}
// Every icon, once it came; asks for it the first time.
function useAll(need = true): All | null {
  const [, tick] = useState(0)
  useEffect(() => {
    if (all || !need) return
    const l = () => tick((n) => n + 1)
    listeners.add(l)
    void loadAll()
    return () => { listeners.delete(l) }
  }, [need])
  return all
}

const svg = (body: string, size: number) => <svg className="icon ws-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: body }} />

export function WsIcon({ name, size = 15 }: { name?: string; size?: number }) {
  const base = WS_ICONS[name ?? '']
  const full = useAll(!base && !!name)
  return svg(base ?? full?.[name!]?.[0] ?? WS_ICONS.layers, size)
}

// Icons that match a search: each word must start a part of the name or of a search word.
function search(list: All, q: string): string[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const parts = (name: string) => `${name.replace(/-/g, ' ')} ${list[name][1]}`.toLowerCase().split(/\s+/)
  const hit = (name: string) => { const ps = parts(name); return words.every((w) => ps.some((p) => p.startsWith(w))) }
  // Names that match first, then the search words.
  const byName = (name: string) => words.every((w) => name.split('-').some((p) => p.startsWith(w))) ? 0 : 1
  return Object.keys(list).filter(hit).sort((a, b) => byName(a) - byName(b))
}

// A popup like the emoji finder: a search field, then the suggested icons and all the others,
// or the icons that match. Arrow keys move in the grid, Enter picks, Escape closes.
export function IconPicker({ value, onPick, onClose }: { value: string; onPick(name: string): void; onClose(): void }) {
  const list = useAll()
  const [q, setQ] = useState('')
  const [at, setAt] = useState(-1)
  const [hover, setHover] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [onClose])
  // Below its button, unless that runs past the bottom of the window: then above.
  const [up, setUp] = useState(false)
  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect()
    if (r && r.bottom > innerHeight - 8) setUp(true)
  }, [])
  const words = q.trim()
  const found = words && list ? search(list, words) : null
  const rest = list ? Object.keys(list).filter((n) => !WS_ICONS[n]) : []
  const flat = found ?? [...WS_ICON_NAMES, ...rest]
  // The icon in the next row down (dir 1) or up (-1), in the column nearest to icon i, as the grid
  // shows them: the headings start new rows, so a fixed row length would land in the wrong column.
  const below = (i: number, dir: 1 | -1): number | undefined => {
    const els = [...(box.current?.querySelectorAll<HTMLElement>('.icon-grid button') ?? [])]
    const cur = els[i]?.getBoundingClientRect()
    if (!cur) return undefined
    const rows = els.map((el, k) => ({ k, r: el.getBoundingClientRect() })).filter(({ r }) => dir > 0 ? r.top > cur.top + 2 : r.top < cur.top - 2)
    if (!rows.length) return undefined
    const top = dir > 0 ? Math.min(...rows.map(({ r }) => r.top)) : Math.max(...rows.map(({ r }) => r.top))
    const x = cur.left + cur.width / 2
    return rows.filter(({ r }) => Math.abs(r.top - top) < 2).sort((a, b) => Math.abs(a.r.left + a.r.width / 2 - x) - Math.abs(b.r.left + b.r.width / 2 - x))[0].k
  }
  const btn = (name: string, i: number) => (
    <button key={name} type="button" aria-label={name} className={`${name === value ? 'cur' : ''}${i === at ? ' on' : ''}`} onClick={() => onPick(name)} onMouseEnter={() => setHover(name)}
      ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
      <WsIcon name={name} size={18} />
    </button>
  )
  return (
    <div className={`icon-picker${up ? ' up' : ''}`} ref={box} data-pid="icon-picker">
      <input autoFocus={!matchMedia('(pointer: coarse)').matches} placeholder="Search icons" value={q} onChange={(e) => { setQ(e.target.value); setAt(-1) }} onKeyDown={(e) => {
        const grid = at >= 0
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => i < 0 ? 0 : below(i, 1) ?? i) }
        else if (e.key === 'ArrowUp' && grid) { e.preventDefault(); setAt((i) => below(i, -1) ?? -1) }
        else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && grid) { e.preventDefault(); setAt((i) => Math.max(0, Math.min(flat.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))) }
        if (e.key === 'Escape') { e.preventDefault(); onClose() }
        if (e.key === 'Enter') { const pick = grid ? flat[at] : found ? flat[0] : undefined; e.preventDefault(); if (pick) onPick(pick) }
      }} />
      <div className="icon-grid" onMouseLeave={() => setHover(null)}>
        {found ? <>
          {found.map(btn)}
          {!found.length && <span className="muted">No icon matches.</span>}
        </> : <>
          <div className="icon-group">Suggested</div>
          {WS_ICON_NAMES.map(btn)}
          <div className="icon-group">All icons</div>
          {list ? rest.map((n, i) => btn(n, WS_ICON_NAMES.length + i)) : <span className="muted">Loading the icons…</span>}
        </>}
      </div>
      {/* The name of the icon under the pointer, or the one the keys reached, or the current one. */}
      <div className="icon-name muted">{hover ?? flat[at] ?? value}</div>
    </div>
  )
}
