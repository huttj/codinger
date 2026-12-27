// Search every emoji by name. Opens as a small popover; Enter takes the first match.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { noTone, TONES, withTone } from '../../../shared/emoji.ts'
import { allEmoji, emojiTone, hasTones, searchEmoji, setEmojiTone, setOwnEmojiTone, toned, topEmoji, type EmojiInfo } from '../emoji.ts'

export function EmojiPicker({ onPick, onClose, sid }: { onPick(e: string): void; onClose(): void; sid?: string }) {
  const [list, setList] = useState<EmojiInfo[]>([])
  const [q, setQ] = useState('')
  // The emoji Enter picks: none until you arrow down into the grid; typing leaves it again.
  const [at, setAt] = useState(-1)
  const box = useRef<HTMLDivElement>(null)
  // The tones of one emoji, over the grid where you held it (a long press or a right-click).
  const [own, setOwn] = useState<{ e: string; x: number; y: number } | null>(null)
  // The panel to choose the one tone, from the button at the end of the search field.
  const [tones, setTones] = useState(false)
  const hold = useRef<{ timer?: number; opened?: boolean }>({})
  useEffect(() => { void allEmoji().then(setList) }, [])
  // Not autoFocus, which scrolls the pane to the field. Not on a touch screen, where the keyboard
  // would come up and move the emoji under the finger.
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!matchMedia('(pointer: coarse)').matches) field.current?.focus({ preventScroll: true }) }, [])
  // Opens below its button, unless that runs past the bottom of the pane that scrolls it
  // (the composer sits under the transcript): then above, or if there's no room there either,
  // scroll the pane until it fits.
  const [up, setUp] = useState(false)
  useLayoutEffect(() => {
    const el = box.current, anchor = el?.offsetParent
    if (!el || !anchor) return
    let pane: HTMLElement | null = el.parentElement
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
    const lim = pane ? pane.getBoundingClientRect() : { top: 0, bottom: innerHeight }
    const a = anchor.getBoundingClientRect(), h = el.offsetHeight, gap = 20
    const fitsDown = a.bottom + 4 + h <= lim.bottom - gap
    const fitsUp = a.top - 4 - h >= lim.top + gap
    setUp(!fitsDown && fitsUp)
    if (!fitsDown && !fitsUp && pane) pane.scrollTop += a.bottom + 4 + h - (lim.bottom - gap)
  }, [list.length > 0])
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [onClose])
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const found = searchEmoji(list, q).slice(0, 120)
  const tone = emojiTone()
  const shown = words.length ? found.map((e) => toned(e.emoji)) : topEmoji(16, sid)
  // With no search, your most used, then every emoji by group to scroll through.
  const groups: [string, EmojiInfo[]][] = []
  if (!words.length) for (const e of list) { const g = groups.at(-1); if (g?.[0] === e.group) g[1].push(e); else groups.push([e.group, [e]]) }
  const flat = [...shown, ...groups.flatMap(([, es]) => es.map((e) => toned(e.emoji)))]
  const COLS = 8
  const openOwn = (e: string, el: HTMLElement) => {
    const b = box.current!.getBoundingClientRect(), r = el.getBoundingClientRect(), w = TONES.length * 36 + 8
    setOwn({ e: noTone(e), x: Math.max(4, Math.min(b.width - w - 4, r.left - b.left + r.width / 2 - w / 2)), y: r.top - b.top })
  }
  const btn = (e: string, i: number) => (
    <button key={`${i}${e}`} className={i === at ? 'on' : ''}
      onClick={() => { if (hold.current.opened) hold.current.opened = false; else onPick(e) }}
      onPointerDown={(ev) => {
        if (!hasTones(e) || ev.button !== 0) return
        const el = ev.currentTarget
        clearTimeout(hold.current.timer)
        hold.current = { timer: window.setTimeout(() => { hold.current.opened = true; openOwn(e, el) }, 450) }
      }}
      onPointerUp={() => clearTimeout(hold.current.timer)} onPointerLeave={() => clearTimeout(hold.current.timer)}
      onContextMenu={(ev) => { if (!hasTones(e)) return; ev.preventDefault(); openOwn(e, ev.currentTarget) }}
      ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>{e}</button>
  )
  return (
    <div className="emoji-picker" ref={box} style={up ? { top: 'auto', bottom: 'calc(100% + 4px)' } : undefined} onMouseDown={(e) => { if (e.target !== e.currentTarget.querySelector('input')) e.preventDefault() }}>
      <div className="emoji-search">
      <input ref={field} placeholder="Search emoji" value={q} onChange={(e) => { setQ(e.target.value); setAt(-1) }} onKeyDown={(e) => {
        const grid = at >= 0
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => i < 0 ? 0 : Math.min(flat.length - 1, i + COLS)) }
        else if (e.key === 'ArrowUp' && grid) { e.preventDefault(); setAt((i) => i - COLS < 0 ? -1 : i - COLS) }
        else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && grid) { e.preventDefault(); setAt((i) => Math.max(0, Math.min(flat.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))) }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (own) setOwn(null); else if (tones) setTones(false); else onClose() }
        // Enter takes the emoji arrowed to, or else the first match of a search.
        if (e.key === 'Enter') { const pick = grid ? flat[at] : words.length ? flat[0] : undefined; if (pick) { e.preventDefault(); onPick(pick) } }
      }} />
      <button className={`emoji-tone-btn${tones ? ' on' : ''}`} aria-label="Skin tone" aria-expanded={tones} onClick={() => { setOwn(null); setTones((v) => !v) }}>{withTone('✋', tone)}</button>
      </div>
      {/* The skin tone of the emoji that have tones; the choice stays for the next time. */}
      {tones && (
        <div className="emoji-tone-pop">
          <div className="muted">Choose your default skin tone</div>
          <div role="radiogroup" aria-label="Skin tone">
            {TONES.map((t) => <button key={t} role="radio" aria-checked={t === tone} aria-label={t ? `Skin tone ${TONES.indexOf(t)}` : 'Default skin tone'}
              className={t === tone ? 'on' : ''} onClick={() => { setEmojiTone(t); setTones(false) }}>{withTone('✋', t)}</button>)}
          </div>
        </div>
      )}
      {own && (
        <div className="emoji-own" role="radiogroup" aria-label="Skin tone of this emoji" style={{ left: own.x, top: Math.max(0, own.y - 40) }}>
          {TONES.map((t) => { const v = withTone(own.e, t); return (
            <button key={t} role="radio" aria-checked={v === toned(own.e)} className={v === toned(own.e) ? 'on' : ''}
              onClick={() => { setOwnEmojiTone(own.e, t); setOwn(null); onPick(v) }}>{v}</button>
          ) })}
        </div>
      )}
      <div className="emoji-grid" onScroll={() => setOwn(null)} onPointerDown={(e) => { if (own && !(e.target as HTMLElement).closest('.emoji-own')) setOwn(null); setTones(false) }}>
        {shown.map((e, i) => btn(e, i))}
        {words.length > 0 && !found.length && <span className="muted">No match</span>}
        {(() => { let i = shown.length; return groups.map(([g, es]) => <div key={g} className="emoji-group"><div className="emoji-group-name">{g}</div>{es.map((e) => btn(toned(e.emoji), i++))}</div>) })()}
      </div>
    </div>
  )
}
