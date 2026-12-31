// Choose a working directory: type its path or a part of its name, pick a recent one
// (from Codinger and from every Claude Code session on this machine), browse for it in
// place, or use the native macOS folder dialog.

import { Fragment, useEffect, useRef, useState } from 'react'
import type { DirListing, RecentDir } from '../../../shared/types.ts'
import { api, currentMachine, LOCAL, state, urlOf } from '../store.ts'
import { timeAgo } from '../util.ts'
import { FolderIcon, UpIcon } from './Icons.tsx'
import { Select } from './Select.tsx'
import { mfetch } from '../e2e.ts'

// Your home directory as ~, on the machine the path is on (the current one by default).
// Windows paths do not care about case.
export const shortPath = (p: string, machine?: string) => {
  const h = machine == null ? state.home : state.machines[machine]?.home
  if (!h) return p
  const at = h.includes('\\') ? p.toLowerCase().startsWith(h.toLowerCase()) : p.startsWith(h)
  return at && (p.length === h.length || '/\\'.includes(p[h.length])) ? '~' + p.slice(h.length) : p
}

// A folder to pick: a recent one has a note.
type Row = { path: string; label: string; note?: string }
const sourceName = { claude: 'Claude Code', both: 'Codinger · Claude Code', codinger: 'Codinger' }

// machine: whose folders; the current session's by default.
// onPick: called after you choose a directory from the menu or the browser, not as you type.
export function DirPicker({ value, onChange, onPick, autoFocus, machine = currentMachine() }: { value: string; onChange(v: string): void; onPick?(p: string): void; autoFocus?: boolean; machine?: string }) {
  const [recent, setRecent] = useState<RecentDir[]>([])
  // The folders the server found, and for which text (server/folders.ts).
  const [found, setFound] = useState<{ q: string; paths: string[] }>({ q: '', paths: [] })
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<string | null>(null) // null until you type
  const [index, setIndex] = useState(0) // -1: none, in the browser
  // before: the directory when the browser opened, for Close.
  const [browsing, setBrowsing] = useState<{ before: string } | null>(null)
  const [listing, setListing] = useState<DirListing | null>(null)
  const [hidden, setHidden] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  const asked = useRef(0)

  useEffect(() => { void api<RecentDir[]>('/api/recent-dirs', 'GET', undefined, machine).then(setRecent).catch(() => {}) }, [machine])
  // Another machine: the browser and the folders found were the last one's.
  useEffect(() => { asked.current++; setBrowsing(null); setListing(null); setFilter(null); setFound({ q: '', paths: [] }) }, [machine])

  const query = (filter ?? '').trim()
  useEffect(() => {
    if (!query) return
    let live = true
    const t = setTimeout(() => void mfetch(urlOf(`/api/fs/search?q=${encodeURIComponent(query)}`, machine))
      .then((r) => r.ok ? r.json() : []).then((paths: string[]) => { if (live) setFound({ q: query, paths }) })
      .catch(() => { if (live) setFound({ q: query, paths: [] }) }), 100)
    return () => { live = false; clearTimeout(t) }
  }, [query, machine])

  // A path is one text; other text is words, which can be anywhere in the path.
  const isPath = /^(~|[/\\]|[a-z]:)/i.test(query)
  const words = isPath ? [query.toLowerCase().replace(/^~/, '')] : query.toLowerCase().split(/\s+/)
  const fits = (p: string) => words.every((w) => p.toLowerCase().includes(w))
  const recents = recent.filter((d) => fits(d.path)).slice(0, query ? 8 : 30)
  const others = !query ? [] : found.paths.filter((p) => (found.q === query || fits(p)) && !recents.some((d) => d.path === p))
  const matches: Row[] = [
    ...recents.map((d) => ({ path: d.path, label: shortPath(d.path, machine), note: `${sourceName[d.source]} · ${timeAgo(d.ts)}` })),
    ...others.map((p) => ({ path: p, label: shortPath(p, machine) })),
  ]

  // A Windows path starts with its drive, C:\, and uses backslashes.
  const sep = listing?.roots ? '\\' : '/'
  const slash = (p: string) => p.endsWith(sep) ? p : p + sep
  // In the browser, the folders of the one it shows; the matches once you type.
  const inFolder = !!browsing && filter === null
  const rows: Row[] = inFolder ? (listing?.dirs ?? []).map((d) => ({ path: slash(listing!.path) + d, label: d })) : matches
  // The browser's text ends with a slash, so that you can type the next folder.
  const text = !browsing ? value : filter ?? (listing ? slash(shortPath(listing.path, machine)) : value)

  const choose = (p: string) => { asked.current++; onChange(p); setFilter(null); setOpen(false); setBrowsing(null); onPick?.(p) }

  // Shows a folder in the browser.
  const go = async (p: string, h = hidden, home = false) => {
    const n = ++asked.current
    try {
      const r = await mfetch(urlOf(`/api/fs/dirs?path=${encodeURIComponent(p)}${h ? '&hidden=1' : ''}`, machine))
      const j = await r.json()
      if (!r.ok) throw new Error(j.error)
      if (n !== asked.current) return
      setListing(j); setErr(null); setFilter(null); setIndex(-1); onChange(j.path)
    } catch (e) {
      if (n !== asked.current) return
      if (home) void go('~', h); else setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const browse = () => {
    setBrowsing({ before: value }); setListing(null); setErr(null); setOpen(false); setFilter(null)
    void go(value.trim() || '~', hidden, true)
    // Not on a touch screen: the keyboard would cover the folders.
    if (matchMedia('(pointer: fine)').matches) input.current?.focus()
  }
  const closeBrowser = () => { asked.current++; if (browsing) onChange(browsing.before); setBrowsing(null); setFilter(null) }

  // The folder marked with the keys stays in view.
  useEffect(() => {
    if (byKey.current) box.current?.querySelector('[data-row].on')?.scrollIntoView({ block: 'nearest' })
    byKey.current = false
  }, [index])
  // The end of a long path shows, where you type.
  useEffect(() => { const el = input.current; if (inFolder && listing && el && document.activeElement === el) { el.setSelectionRange(el.value.length, el.value.length); el.scrollLeft = el.scrollWidth } }, [listing, inFolder])

  const finder = async () => {
    setPicking(true)
    try { const r = await api<{ path: string | null }>('/api/fs/pick', 'POST', { path: value }, LOCAL); if (r.path) choose(r.path) } finally { setPicking(false) }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const move = (i: number) => { e.preventDefault(); byKey.current = true; setIndex(i) }
    if (browsing) {
      if (e.key === 'ArrowDown') move(Math.min(index + 1, rows.length - 1))
      else if (e.key === 'ArrowUp') move(Math.max(index - 1, inFolder ? -1 : 0))
      else if (e.key === 'Enter') {
        // Enter opens the folder marked. With none marked, it uses the folder on view.
        e.preventDefault()
        if (rows[index]) void go(rows[index].path)
        else if (inFolder && listing) choose(listing.path)
      } else if (e.key === 'Escape') { e.stopPropagation(); closeBrowser() }
      return
    }
    if (e.key === 'ArrowDown' && !open && rows.length) { e.preventDefault(); setOpen(true); setIndex(0); return }
    if (!open || !rows.length) return
    if (e.key === 'ArrowDown') move(Math.min(index + 1, rows.length - 1))
    else if (e.key === 'ArrowUp') move(Math.max(index - 1, 0))
    else if (e.key === 'Enter' && rows[index]) { e.preventDefault(); choose(rows[index].path) }
    else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) }
  }

  const root = !listing ? '/' : listing.roots ? listing.path.slice(0, 3) : '/'
  const crumbs = listing ? listing.path.slice(root.length).split(sep).filter(Boolean) : []
  const keep = (e: React.MouseEvent) => e.preventDefault() // the field keeps the focus

  return (
    <div className="dir-picker" ref={box}>
      <div className="dir-row">
        <input
          ref={input}
          autoFocus={autoFocus}
          className="mono"
          value={text}
          placeholder="Search, or type a path"
          aria-label="Directory"
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          // Focus alone does not open the menu: Down, typing or a click does.
          onMouseDown={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          // In the browser, the directory stays the folder on view while you type.
          onChange={(e) => { if (!browsing) { onChange(e.target.value); setOpen(true) } setFilter(e.target.value); setIndex(0) }}
          onKeyDown={onKeyDown}
        />
        <button type="button" onClick={() => { if (browsing) closeBrowser(); else browse() }}>{browsing ? 'Close' : 'Browse…'}</button>
        {!state.web && machine === LOCAL && state.machines[LOCAL]?.platform === 'darwin' && <button type="button" disabled={picking} onClick={finder} title="Choose a folder in Finder">{picking ? 'Waiting…' : 'Finder…'}</button>}
      </div>
      {open && !browsing && rows.length > 0 && (
        <div className="dir-menu" onMouseDown={keep}>
          {rows.map((d, i) => (
            <Fragment key={d.path}>
              {i === 0 && recents.length > 0 && <div className="dir-menu-head">{query ? 'Matching recent directories' : 'Recent directories'}</div>}
              {i === recents.length && <div className="dir-menu-head">Other folders</div>}
              <button type="button" data-row className={i === index ? 'on' : ''} onMouseEnter={() => setIndex(i)} onClick={() => choose(d.path)}>
                <span className="mono">{d.label}</span>
                {d.note && <span className="muted">{d.note}</span>}
              </button>
            </Fragment>
          ))}
        </div>
      )}
      {browsing && !listing && <div className="dir-browser muted pad">{err ?? 'Loading…'}</div>}
      {browsing && listing && (
        <div className="dir-browser">
          <div className="crumbs">
            {listing.roots && listing.roots.length > 1
              ? <Select value={root} label="Drive" onChange={(r) => void go(r)} options={listing.roots.map((r) => ({ value: r, label: r }))} />
              : <button type="button" className="link" onMouseDown={keep} onClick={() => void go(root)}>{root}</button>}
            {crumbs.map((c, i) => <button type="button" key={i} className="link" onMouseDown={keep} onClick={() => void go(root + crumbs.slice(0, i + 1).join(sep))}>{c}{sep}</button>)}
          </div>
          <div className="dir-list" onMouseDown={keep}>
            {inFolder && listing.parent && <button type="button" onClick={() => void go(listing.parent!)}><UpIcon size={13} /> ..</button>}
            {rows.map((d, i) => <button type="button" data-row key={d.path} className={i === index ? 'on' : ''} onClick={() => void go(d.path)} onDoubleClick={() => choose(d.path)}><FolderIcon size={13} /> {d.label}</button>)}
            {!rows.length && <div className="muted pad">{inFolder ? 'No subfolders' : found.q === query ? 'No folders found' : 'Searching…'}</div>}
          </div>
          <div className="dir-foot">
            <label className="toggle"><input type="checkbox" checked={hidden} onChange={(e) => { setHidden(e.target.checked); void go(listing.path, e.target.checked) }} /> Hidden folders</label>
            {err && <span className="muted">{err}</span>}
            <button type="button" className="primary" onClick={() => choose(listing.path)}>Use {shortPath(listing.path, machine)}</button>
          </div>
        </div>
      )}
    </div>
  )
}
