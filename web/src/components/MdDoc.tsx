// A markdown file in the Files tab (FileView.tsx), shown as a document: a column that is easy to
// read, its front matter as a small table, and an outline of its headings at the side when there is
// room. Select text to comment on it: the comment is a draft of the session (review.ts addLine, with
// the passage as its quote) and goes to the agent with your next message, with the file's lines of
// the passage. Each top-level block of the file renders on its own, so each knows its lines.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { lexer } from 'marked'
import type { LineComment } from '../../../shared/review.ts'
import { renderMd } from '../util.ts'
import { setHighlights } from '../anchoring.ts'
import { addLine, linesOf } from '../review.ts'
import { draftsOf, removeDraft, state, type LineDraft } from '../store.ts'
import { lastEmoji, topEmoji, usedEmoji } from '../emoji.ts'
import { LineCard } from './Review.tsx'
import { EmojiPicker } from './EmojiPicker.tsx'
import { CommentIcon, PlusIcon, XIcon } from './Icons.tsx'

// Images and links with a path relative to the file come from its folder; a link to a heading
// (#name) scrolls to it in the file, not the page.
export function fixLinks(root: HTMLElement, url: (p: string) => string, dir: string, onLink: (href: string) => void) {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  const local = (u: string | null) => !!u && !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/api\/)/i.test(u)
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src')
    if (local(src)) img.src = url(dir + sep + decodeURI(src!))
  }
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href')
    if (a.dataset.fixed) continue
    a.dataset.fixed = '1'
    if (local(href)) a.addEventListener('click', (e) => { e.preventDefault(); onLink(decodeURI(href!.split('#')[0])) })
    else if (href?.startsWith('#')) a.addEventListener('click', (e) => {
      e.preventDefault()
      root.querySelector(`[id="${CSS.escape(`md-${decodeURIComponent(href.slice(1))}`)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    })
  }
}

// items: the lines of each item of a list, which the gutter takes one by one.
type Block = { line: number; end: number; html: string; items?: [number, number][] }
type Heading = { depth: number; text: string; id: string }

// GitHub's names for headings: lower case, no punctuation, a hyphen for each space; a second one gets -1.
// The element's id has md- before it, so it is not the id of something else on the page.
const slug = (t: string) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
const plain = (t: string) => t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/<[^>]+>/g, '')

function parse(src: string): { front: [string, string][] | null; blocks: Block[]; headings: Heading[] } {
  let text = src.replace(/\r\n?/g, '\n')
  let line = 1
  let front: [string, string][] | null = null
  const fm = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (fm) {
    front = fm[1].split('\n').flatMap((l): [string, string][] => {
      const m = /^([\w.-]+):\s*(.*)$/.exec(l)
      return m ? [[m[1], m[2].replace(/^(["'])(.*)\1$/, '$2')]] : l.trim() ? [['', l.trim()]] : []
    })
    line += fm[0].split('\n').length - 1
    text = text.slice(fm[0].length)
  }
  // Reference links ([text][1]) need their definitions in each block that uses one.
  const defs = text.split('\n').filter((l) => /^ {0,3}\[[^\]]+\]:\s*\S/.test(l)).join('\n')
  const blocks: Block[] = []
  const headings: Heading[] = []
  const used = new Map<string, number>()
  for (const t of lexer(text)) {
    const nl = t.raw.split('\n').length - 1
    const start = line
    line += nl
    if (t.type === 'space' || t.type === 'def') continue
    let html = renderMd(defs && t.raw.includes('[') ? `${t.raw}\n\n${defs}` : t.raw)
    if (t.type === 'heading') {
      const name = plain(t.text)
      const base = slug(name) || 'section'
      const n = used.get(base) ?? 0
      used.set(base, n + 1)
      const id = n ? `${base}-${n}` : base
      html = html.replace(/^<h([1-6])/, `<h$1 id="md-${id}"`)
      headings.push({ depth: t.depth, text: name, id })
    }
    const lastOf = (from: number, raw: string) => from + Math.max(0, raw.split('\n').length - 1 - (raw.endsWith('\n') ? 1 : 0))
    let items: [number, number][] | undefined
    if (t.type === 'list') {
      let l = start
      items = t.items.map((it: { raw: string }) => { const a = l; l += it.raw.split('\n').length - 1; return [a, lastOf(a, it.raw)] as [number, number] })
    }
    blocks.push({ line: start, end: lastOf(start, t.raw), html, ...(items ? { items } : {}) })
  }
  return { front, blocks, headings }
}

// The range of the quote in els: the words in order, with any space between them (a selection
// across blocks has a newline where the text has none). Its first 60 words only.
function findQuote(els: HTMLElement[], quote: string): Range | null {
  const words = quote.trim().split(/\s+/).filter(Boolean).slice(0, 60)
  if (!words.length) return null
  const nodes: Text[] = []
  for (const el of els) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n as Text)
  }
  let all = ''
  const starts = nodes.map((n) => { const s = all.length; all += n.data; return s })
  const m = new RegExp(words.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')).exec(all)
  if (!m) return null
  const at = (o: number, end: boolean): [Text, number] => {
    let i = nodes.length - 1
    while (i > 0 && (end ? starts[i] >= o : starts[i] > o)) i--
    return [nodes[i], o - starts[i]]
  }
  const r = document.createRange()
  r.setStart(...at(m.index, false))
  r.setEnd(...at(m.index + m[0].length, true))
  return r
}

type Props = {
  sid: string; path: string; rel: string; group?: string; text: string; line?: number; at: number
  url(p: string): string; dir: string; onLink(href: string): void
}

export function MdDoc({ sid, path, rel, group, text, line, at, url, dir, onLink }: Props) {
  const el = useRef<HTMLElement>(null)
  const { front, blocks, headings } = useMemo(() => parse(text), [text])
  useEffect(() => { if (el.current) fixLinks(el.current, url, dir, onLink) }, [text])
  // Each item of a list knows its lines, for the gutter.
  useLayoutEffect(() => {
    el.current?.querySelectorAll<HTMLElement>('.fb-blk').forEach((b, i) => {
      const items = blocks[i]?.items
      if (!items) return
      b.querySelectorAll<HTMLElement>(':scope > ul > li, :scope > ol > li').forEach((li, j) => {
        if (!items[j]) return
        li.dataset.line = String(items[j][0])
        li.dataset.end = String(items[j][1])
      })
    })
  }, [blocks])

  // The comments on this file: each after the block where its passage ends. Reactions show in the gutter.
  const all = linesOf(sid, path)
  const notes = all.filter((d) => !d.reaction)
  const after = new Map<number, typeof notes>()
  for (const d of notes) {
    let i = blocks.findIndex((b) => d.end >= b.line && d.end <= b.end)
    if (i < 0) i = blocks.findLastIndex((b) => b.line <= d.end)
    if (i < 0) i = blocks.length - 1
    after.set(i, [...after.get(i) ?? [], d])
  }
  const blockEls = (a: number, b: number) => [...el.current?.querySelectorAll<HTMLElement>('.fb-blk') ?? []]
    .filter((x) => Number(x.dataset.end) >= a && Number(x.dataset.line) <= b)
  // The passage of each comment in yellow, as in the chat: darker for one not sent yet. A reaction to
  // a whole paragraph has none.
  const sent = sentOn(sid, path)
  const key = JSON.stringify([notes.map((d) => [d.id, d.line, d.end, d.quote]), sent.map((c) => [c.line, c.end, c.quote, c.reaction])])
  useEffect(() => {
    const keys: string[] = []
    const mark = (k: string, kind: string, c: { line: number; end: number; quote?: string }) => {
      const r = c.quote ? findQuote(blockEls(c.line, c.end), c.quote) : null
      if (r) { keys.push(k); setHighlights(k, kind, [r]) }
    }
    for (const d of notes) mark(`fbdoc:${d.id}`, 'draft', d)
    sent.forEach((c, i) => { if (!c.reaction) mark(`fbdoc:sent:${i}`, 'sent', c) })
    return () => { for (const k of keys) setHighlights(k, 'draft', []) }
  }, [key, text])

  // A link to a line (from a sent comment, or a path with :line) shows its block.
  useLayoutEffect(() => {
    if (!line) return
    const b = blockEls(line, line)[0]
    if (!b) return
    b.scrollIntoView({ block: 'center' })
    b.classList.remove('flash')
    void b.offsetWidth
    b.classList.add('flash')
  }, [line, at, blocks])

  // A selection in the text starts a comment on it.
  useEffect(() => {
    const root = el.current
    if (!root) return
    const elOf = (n: Node) => n instanceof Element ? n : n.parentElement
    const comment = () => {
      const sel = getSelection()
      if (!sel?.rangeCount || sel.isCollapsed) return
      const r = sel.getRangeAt(0)
      if (!root.contains(r.commonAncestorContainer)) return
      const a = elOf(r.startContainer)?.closest<HTMLElement>('.fb-blk'), b = elOf(r.endContainer)?.closest<HTMLElement>('.fb-blk')
      const quote = sel.toString().trim().replace(/\n{3,}/g, '\n\n')
      if (!a || !b || !root.contains(a) || !root.contains(b) || !quote) return
      sel.removeAllRanges()
      addLine(sid, { group, path, rel, line: Number(a.dataset.line), end: Number(b.dataset.end), code: '', quote, verdict: 'unsure', text: '' })
    }
    const up = () => setTimeout(comment, 0)
    // On a touch screen the selection settles after the last move of its handles.
    const touch = matchMedia('(pointer: coarse)')
    let wait = 0, down = 0
    const fingers = (e: TouchEvent) => { down = e.touches.length; settle() }
    const settle = () => { clearTimeout(wait); if (touch.matches && !down) wait = window.setTimeout(comment, 500) }
    root.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', settle)
    for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.addEventListener(t, fingers, { passive: true })
    return () => {
      clearTimeout(wait)
      root.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', settle)
      for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) document.removeEventListener(t, fingers)
    }
  }, [sid, path, rel, group])

  // The outline: the heading you read now is the last one above the top of the view.
  const outline = headings.filter((h) => h.depth <= 3)
  const top = Math.min(...outline.map((h) => h.depth))
  const [here, setHere] = useState<string | null>(null)
  const headingEl = (id: string) => el.current?.querySelector<HTMLElement>(`[id="${CSS.escape(`md-${id}`)}"]`)
  useEffect(() => {
    const scroller = el.current?.closest('.fb-content')
    if (!scroller || outline.length < 2) return
    const look = () => {
      const y = scroller.getBoundingClientRect().top + 24
      let cur: string | null = null
      for (const h of outline) { const e = headingEl(h.id); if (e && e.getBoundingClientRect().top <= y) cur = h.id }
      setHere(cur ?? outline[0].id)
    }
    look()
    scroller.addEventListener('scroll', look, { passive: true })
    return () => scroller.removeEventListener('scroll', look)
  }, [blocks])

  return (
    <div className="fb-doc-wrap">
      <article ref={el} className="md fb-doc" data-pid="md-doc">
        <Gutter sid={sid} doc={el} path={path} rel={rel} group={group} drafts={all.filter((d) => d.reaction)} sent={sent.filter((c) => c.reaction)} blocks={blocks} />
        {front && front.length > 0 && (
          <dl className="fb-front" data-pid="md-front-matter">
            {front.map(([k, v], i) => <Fragment key={i}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
          </dl>
        )}
        {after.get(-1)?.map((d) => <LineCard key={d.id} sid={sid} d={d} focus={state.focus === d.id} />)}
        {blocks.map((b, i) => (
          <Fragment key={`${i}:${b.line}`}>
            <div className="fb-blk" data-line={b.line} data-end={b.end} dangerouslySetInnerHTML={{ __html: b.html }} />
            {after.get(i)?.map((d) => <LineCard key={d.id} sid={sid} d={d} focus={state.focus === d.id} />)}
          </Fragment>
        ))}
        {!blocks.length && !front?.length && <p className="muted">This file is empty.</p>}
      </article>
      {outline.length >= 2 && (
        <nav className="fb-outline" data-pid="md-outline" aria-label="Outline">
          {outline.map((h) => (
            <a key={h.id} href={`#${h.id}`} className={here === h.id ? 'on' : ''} style={{ paddingLeft: 8 + (h.depth - top) * 12 }}
              onClick={(e) => { e.preventDefault(); headingEl(h.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }}>{h.text}</a>
          ))}
        </nav>
      )}
    </div>
  )
}

// The comments on a file that went to the agent in this session's messages.
function sentOn(sid: string, path: string): LineComment[] {
  const out: LineComment[] = []
  for (const e of state.events[sid] ?? []) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'review') for (const c of p.comments) if (c.path === path && c.quote != null) out.push(c)
  return out
}

// What the gutter reacts to: a paragraph, a heading, a table and the like, or an item of a list.
type Target = { el: HTMLElement; line: number; end: number; top: number }
const quoteOf = (el: HTMLElement) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300)

// The gutter at the left of the text, as beside a reply in the chat: the reactions to each passage,
// and, beside the passage under the pointer, a button. A click on it adds your last emoji (on a
// passage with reactions: opens a comment on it); a press held for a moment, or a drag, opens the
// row of emoji, with + for more and a comment button.
function Gutter({ sid, doc, path, rel, group, drafts, sent, blocks }: {
  sid: string; doc: React.RefObject<HTMLElement | null>; path: string; rel: string; group?: string
  drafts: LineDraft[]; sent: LineComment[]; blocks: Block[]
}) {
  const [target, setTarget] = useState<Target | null>(null)
  const [row, setRow] = useState<Target | null>(null)       // the passage whose row of emoji is open
  const [search, setSearch] = useState<Target | null>(null)
  const [tops, setTops] = useState<Map<string, number>>(new Map())
  // top: the middle of its first line, from the top of the document.
  const targetOf = (el: HTMLElement): Target => {
    const inner = el.classList.contains('fb-blk') && el.firstElementChild instanceof HTMLElement ? el.firstElementChild : el
    const d = doc.current!.getBoundingClientRect(), b = inner.getBoundingClientRect(), cs = getComputedStyle(inner)
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5
    return { el, line: Number(el.dataset.line), end: Number(el.dataset.end), top: b.top - d.top + parseFloat(cs.paddingTop || '0') + lh / 2 }
  }
  // A list is not one passage: each of its items is.
  const targets = () => [...doc.current?.querySelectorAll<HTMLElement>('.fb-blk[data-line], li[data-line]') ?? []]
    .filter((x) => !x.querySelector(':scope > ul > li[data-line], :scope > ol > li[data-line]'))

  // Where each passage with reactions is, again after each change of the layout.
  const key = (line: number, end: number) => `${line}-${end}`
  const marked = new Map<string, { line: number; end: number; emoji: string[]; draft: boolean }>()
  for (const c of [...sent, ...drafts]) {
    const k = key(c.line, c.end)
    const m = marked.get(k) ?? { line: c.line, end: c.end, emoji: [], draft: false }
    if (!m.emoji.includes(c.text.trim())) m.emoji.push(c.text.trim())
    if ('id' in c) m.draft = true
    marked.set(k, m)
  }
  const sig = [...marked.keys()].join(',')
  useLayoutEffect(() => {
    const root = doc.current
    if (!root) return
    const place = () => {
      const t = new Map<string, number>()
      for (const x of targets()) { const k = key(Number(x.dataset.line), Number(x.dataset.end)); if (marked.has(k)) t.set(k, targetOf(x).top) }
      setTops(t)
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(root)
    return () => ro.disconnect()
  }, [sig, blocks])

  // The passage under the pointer: the smallest whose first line is level with it.
  useEffect(() => {
    const root = doc.current, wrap = root?.parentElement
    if (!root || !wrap) return
    const move = (e: MouseEvent) => {
      if (row || search) return
      const r = root.getBoundingClientRect()
      if (e.clientX < r.left - 48 || e.clientX > r.right) { setTarget(null); return }
      let best: HTMLElement | null = null, h = Infinity
      for (const x of targets()) {
        const b = x.getBoundingClientRect()
        if (e.clientY >= b.top - 4 && e.clientY <= b.bottom + 4 && b.height < h) { best = x; h = b.height }
      }
      setTarget((t) => best ? (t?.el === best ? t : targetOf(best)) : null)
    }
    const leave = () => { if (!row && !search) setTarget(null) }
    wrap.addEventListener('mousemove', move)
    wrap.addEventListener('mouseleave', leave)
    return () => { wrap.removeEventListener('mousemove', move); wrap.removeEventListener('mouseleave', leave) }
  }, [row, search, blocks])

  const mine = (t: { line: number; end: number }) => draftsOf(sid).filter((d): d is LineDraft => d.kind === 'line' && !!d.reaction && d.path === path && d.line === t.line && d.end === t.end)
  const toggle = (emoji: string, t: Target) => {
    setRow(null)
    if (emoji === '+') { setSearch(t); return }
    setSearch(null)
    if (emoji === 'comment') return comment(t)
    const had = mine(t)
    if (emoji === 'remove') { for (const d of had) removeDraft(sid, d.id); return }
    const same = had.find((d) => d.text.trim() === emoji)
    if (same) { removeDraft(sid, same.id); return }
    usedEmoji(emoji, sid)
    addLine(sid, { group, path, rel, line: t.line, end: t.end, code: '', quote: quoteOf(t.el), reaction: true, verdict: 'unsure', text: emoji })
  }
  const comment = (t: Target) => addLine(sid, { group, path, rel, line: t.line, end: t.end, code: '', quote: quoteOf(t.el), verdict: 'unsure', text: '' })
  // A click does the button's own thing; a press held for 350 ms, or a drag up, opens the row.
  const press = (t: Target, click: () => void) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const y0 = e.clientY
    let opened = false
    const open = () => { if (!opened) { opened = true; setRow(t) } }
    const timer = setTimeout(open, 350)
    const move = (m: PointerEvent) => { if (y0 - m.clientY > 8) { clearTimeout(timer); open() } }
    const up = () => {
      clearTimeout(timer)
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      if (!opened) click()
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }

  // The row of emoji opens above its button, in the page's body (the file's scroll would clip it).
  const pop = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    const el = pop.current, at = btn.current
    if (!el || !at) return
    const a = at.getBoundingClientRect(), own = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(a.left - 6, innerWidth - own.width - 8))}px`
    el.style.top = `${a.top - 4 - own.height < 8 ? a.bottom + 4 : a.top - 4 - own.height}px`
  })
  useEffect(() => {
    if (!row) return
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('.ack-pop, .fb-gutter')) setRow(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setRow(null) }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [row])

  const popFor = (t: Target) => {
    const on = new Set(mine(t).map((d) => d.text.trim()))
    return createPortal(
      <div className="ack-pop" ref={pop}>
        {on.size > 0 && <button className="ack-clear" aria-label="Remove your reactions" onClick={() => toggle('remove', t)}><XIcon size={14} /></button>}
        <div className="ack-row">
          {[...new Set([...on, ...topEmoji(8, sid)])].slice(0, Math.max(8, on.size)).map((e) => <button key={e} className={on.has(e) ? 'on' : ''} onClick={() => toggle(e, t)}><span>{e}</span></button>)}
          <button className="more-emoji" aria-label="More emoji" onClick={() => toggle('+', t)}><span><PlusIcon size={17} /></span></button>
          <button className="more-emoji" aria-label="Comment" onClick={() => toggle('comment', t)}><span><CommentIcon size={17} /></span></button>
        </div>
      </div>, document.body)
  }
  const hereKey = target && key(target.line, target.end)
  return (
    <div className="fb-gutter">
      {[...marked].map(([k, m]) => tops.has(k) && (
        <div key={k} className="rail-row" style={{ top: tops.get(k) }}>
          <div className="rail-ack">
            <button ref={row && key(row.line, row.end) === k ? btn : undefined} className={`react-mark${m.draft ? ' draft' : ''}`}
              onPointerDown={(e) => {
                const x = targets().find((el) => key(Number(el.dataset.line), Number(el.dataset.end)) === k)
                if (x) { const t = targetOf(x); press(t, () => comment(t))(e) }
              }}>{m.emoji.map((em) => <span key={em} className="em">{em}</span>)}</button>
          </div>
        </div>
      ))}
      {target && !marked.has(hereKey!) && (
        <div className="rail-row" style={{ top: target.top }}>
          <div className="rail-ack">
            <button ref={row ? btn : undefined} className="ack-btn" aria-label="React with your last emoji" onPointerDown={press(target, () => toggle(lastEmoji(), target))}>
              <span>{lastEmoji()}</span>
            </button>
          </div>
        </div>
      )}
      {row && popFor(row)}
      {search && <EmojiPicker sid={sid} onPick={(e) => toggle(e, search)} onClose={() => setSearch(null)} />}
    </div>
  )
}
