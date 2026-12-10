// A markdown file in the Files tab (FileView.tsx), shown as a document: a column that is easy to
// read, its front matter as a small table, and an outline of its headings at the side when there is
// room. Comments and reactions on it work as in the chat (FileNotes.tsx): a draft of the session, with
// the passage as its quote, that goes to the agent with your next message, with the file's lines of
// the passage. Each top-level block of the file renders on its own, so each knows its lines.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lexer, type Token } from 'marked'
import DOMPurify from 'dompurify'
import { marked } from '../util.ts'
import { FileNotes } from './FileNotes.tsx'

// A path that a document names: a full one (/…, ~/…, C:\…) as it is, else from the document's folder.
export function inDir(dir: string, p: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  return /^[/~]/.test(p) || /^[a-z]:[\\/]/i.test(p) ? p : dir + sep + p
}

// Links with a path relative to the file open that file in the Files tab; a link to a heading
// (#name) scrolls to it in the file, not the page. (docHtml already gave images their addresses.)
export function fixLinks(root: HTMLElement, onLink: (href: string) => void) {
  const local = (u: string | null) => !!u && !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/api\/)/i.test(u)
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href')
    if (a.dataset.fixed || a.dataset.session) continue
    a.dataset.fixed = '1'
    if (local(href)) a.addEventListener('click', (e) => { e.preventDefault(); onLink(decodeURI(href!.split('#')[0])) })
    else if (href?.startsWith('#')) a.addEventListener('click', (e) => {
      e.preventDefault()
      root.querySelector(`[id="${CSS.escape(`md-${decodeURIComponent(href.slice(1))}`)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    })
  }
}

// The HTML of a markdown document. Anyone can write a document (an agent, or a file you downloaded),
// and it shows in Codinger's own page, which can call Codinger's API. So it gets less than a message.
// DOMPurify removes scripts, event handlers, javascript: links and frames for all markdown (util.ts).
// Here it also removes forms and their controls (a task list keeps its checkboxes, which do nothing),
// <style>, and each address of Codinger's API in src, href and CSS, so the document sends no request
// to the API, except for the files that it shows (src: the Files tab's address of a file, with the
// checks of that route). An image, a video or audio with a path (in markdown or in HTML) gets that address.
// The ids and names of the HTML get "user-content-" before them, so they do not change window's names.
let docSrc: ((p: string) => string) | null = null
let docFiles = ''
const DOC_CONFIG = {
  FORBID_TAGS: ['form', 'button', 'select', 'textarea', 'option', 'optgroup', 'datalist', 'output', 'style', 'link', 'meta', 'base', 'object', 'embed', 'dialog', 'template'],
  FORBID_ATTR: ['srcset', 'action', 'formaction', 'ping', 'background', 'autofocus', 'form'],
  SANITIZE_NAMED_PROPS: true,
}
const MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK'])
const SCHEME = /^([a-z][a-z0-9+.-]*:|\/\/|#)/i
// An address of Codinger's API on this page's own origin (also /m/<machine>/api/… on the hub).
function toApi(v: string): boolean {
  try {
    const u = new URL(v, location.href)
    return u.origin === location.origin && /(^|\/)api\//i.test(u.pathname)
  } catch { return false }
}
const fileRoute = (v: string) => !!docFiles && new URL(v, location.href).href.startsWith(docFiles)
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (!docSrc) return
  const el = node as Element
  if (el.tagName === 'INPUT') {
    if (el.getAttribute('type') !== 'checkbox') { el.remove(); return }
    el.setAttribute('disabled', '')
  }
  if (el.tagName === 'A' && el.hasAttribute('data-session')) return
  for (const name of ['src', 'href', 'poster', 'xlink:href']) {
    let v = el.getAttribute(name)?.trim()
    if (v == null) continue
    if ((name === 'src' || name === 'poster') && MEDIA_TAGS.has(el.tagName) && !SCHEME.test(v) && !fileRoute(v)) {
      let p = v
      try { p = decodeURI(v) } catch { /* as written */ }
      v = docSrc(p)
      el.setAttribute(name, v)
    }
    if (toApi(v) && !(name !== 'href' && fileRoute(v))) el.removeAttribute(name)
  }
  // CSS that loads an address (url(), image-set()).
  const style = (el as HTMLElement).style
  if (style?.length) {
    for (let i = style.length - 1; i >= 0; i--) if (/url\(|image-set\(|image\(/i.test(style.getPropertyValue(style[i]))) style.removeProperty(style[i])
    if (!style.length) el.removeAttribute('style')
  }
})
function docHtml(md: string, src: (p: string) => string): string {
  const probe = src('/'), at = probe.indexOf('path=')
  docFiles = at < 0 ? '' : new URL(probe.slice(0, at + 5), location.href).href
  docSrc = src
  try { return DOMPurify.sanitize(marked.parse(md, { async: false }) as string, DOC_CONFIG) }
  finally { docSrc = null; docFiles = '' }
}

// Markdown of a document as HTML: its changes in the Files tab (FileView.tsx). src: the address of a
// file that it names (from its folder: inDir).
export function renderDoc(md: string, src: (p: string) => string): string {
  return docHtml(lexer(md).map((t) => t.type === 'code' ? t.raw : withImages(t.raw, src)).join(''), src)
}

// items: the lines of each item of a list, which the gutter takes one by one. table: a markdown table,
// with a row on each line. raw: it has HTML of its own.
type Block = { line: number; end: number; html: string; items?: [number, number][]; table?: true; raw?: true }
type Heading = { depth: number; text: string; id: string }

// GitHub's names for headings: lower case, no punctuation, a hyphen for each space; a second one gets -1.
// The element's id has md- before it, so it is not the id of something else on the page.
const slug = (t: string) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
const plain = (t: string) => t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/<[^>]+>/g, '')

// Images with a path (relative to the file's folder, or full): the Files tab's address of that file,
// so they show (marked in util.ts draws a local image path as missing: in a message that is a file not kept yet).
const IMG = /!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))((?:\s+"[^"\n]*")?\s*)\)/g
function withImages(md: string, src: (p: string) => string): string {
  return md.replace(IMG, (m, alt: string, angled?: string, bare?: string, title = '') => {
    const p = angled ?? bare ?? ''
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\/api\/)/i.test(p)) return m
    let f = p
    try { f = decodeURI(p) } catch { /* as written */ }
    return `![${alt}](<${src(f)}>${title})`
  })
}

// How many tags the HTML of a block leaves open (less those it closes), without code spans and void tags.
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i
function depth(raw: string): number {
  let d = 0
  for (const m of raw.replace(/`[^`\n]*`/g, '').matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*?(\/?)>/gi)) if (!VOID.test(m[2]) && !m[3]) d += m[1] ? -1 : 1
  return d
}
const hasHtml = (x: unknown): boolean => Array.isArray(x) ? x.some(hasHtml)
  : !!x && typeof x === 'object' && ((x as Token).type === 'html' || Object.values(x).some((v) => typeof v === 'object' && hasHtml(v)))

function parse(src: string, img: (p: string) => string): { front: [string, string][] | null; blocks: Block[]; headings: Heading[] } {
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
  const tokens = lexer(text)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const start = line
    if (t.type === 'space' || t.type === 'def') { line += t.raw.split('\n').length - 1; continue }
    // An HTML block that opens a tag and closes it after a blank line (a <details> with markdown in
    // it) is one block with what is between: each block renders on its own, so a part would close the tag.
    let last = i
    if (t.type === 'html') for (let j = i, open = 0; j < tokens.length; j++) {
      if (tokens[j].type !== 'code') open += depth(tokens[j].raw)
      if (j === i && open <= 0) break
      if (open <= 0) { last = j; break }
    }
    const part = tokens.slice(i, last + 1)
    const all = part.map((x) => x.raw).join('')
    line += all.split('\n').length - 1
    i = last
    const raw = part.map((x) => x.type === 'code' ? x.raw : withImages(x.raw, img)).join('')
    let html = docHtml(defs && raw.includes('[') ? `${raw}\n\n${defs}` : raw, img)
    // HTML that the sanitizer removed whole (a <script>, a <form>) leaves nothing to show.
    if (!html.replace(/<\/?(p|div|span)\b[^>]*>/gi, '').trim()) continue
    if (part.length === 1 && t.type === 'heading') {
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
    if (part.length === 1 && t.type === 'list') {
      let l = start
      items = t.items.map((it: { raw: string }) => { const a = l; l += it.raw.split('\n').length - 1; return [a, lastOf(a, it.raw)] as [number, number] })
    }
    blocks.push({
      line: start, end: lastOf(start, all), html, ...(items ? { items } : {}),
      ...(part.length === 1 && t.type === 'table' ? { table: true } : {}), ...(part.some(hasHtml) ? { raw: true } : {}),
    })
  }
  return { front, blocks, headings }
}

type Props = {
  sid: string; path: string; rel: string; group?: string; text: string; line?: number; at: number
  url(p: string): string; dir: string; onLink(href: string): void
}

export function MdDoc({ sid, path, rel, group, text, line, at, url, dir, onLink }: Props) {
  const el = useRef<HTMLElement>(null)
  const { front, blocks, headings } = useMemo(() => parse(text, (p) => url(inDir(dir, p))), [text, dir])
  useEffect(() => { if (el.current) fixLinks(el.current, onLink) }, [text])
  // Each item of a list and each row of a table knows its lines, for comments and reactions on it alone.
  useLayoutEffect(() => {
    const set = (x: HTMLElement, a: number, b: number) => { x.dataset.line = String(a); x.dataset.end = String(b) }
    el.current?.querySelectorAll<HTMLElement>('.fb-blk').forEach((b, i) => {
      const blk = blocks[i]
      if (!blk) return
      b.querySelectorAll<HTMLElement>(':scope > ul > li, :scope > ol > li').forEach((li, j) => { if (blk.items?.[j]) set(li, ...blk.items[j]) })
      // The head row is the first line of a table, the line under it is the rule, then a row on each line.
      const t = blk.table && b.querySelector<HTMLElement>(':scope > table')
      if (!t) return
      const head = t.querySelector<HTMLElement>('thead tr')
      if (head) set(head, blk.line, blk.line)
      t.querySelectorAll<HTMLElement>('tbody tr').forEach((tr, j) => set(tr, blk.line + 2 + j, blk.line + 2 + j))
    })
  }, [blocks])

  // The text and its outline (main) never move for the comment cards (FileNotes.tsx): they go at the
  // right of both when there is room, and float over the text when not.
  const wrap = useRef<HTMLDivElement>(null), main = useRef<HTMLDivElement>(null)
  const blockEls = (a: number, b: number) => [...el.current?.querySelectorAll<HTMLElement>('.fb-blk') ?? []]
    .filter((x) => Number(x.dataset.end) >= a && Number(x.dataset.line) <= b)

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
    <div ref={wrap} className="fb-doc-wrap">
      <div ref={main} className="fb-doc-main">
      <article ref={el} className="md fb-doc" data-pid="md-doc">
        {front && front.length > 0 && (
          <dl className="fb-front" data-pid="md-front-matter">
            {front.map(([k, v], i) => <Fragment key={i}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
          </dl>
        )}
        {blocks.map((b, i) => (
          <Fragment key={`${i}:${b.line}`}>
            <div className={b.raw ? 'fb-blk fb-raw' : 'fb-blk'} data-line={b.line} data-end={b.end} dangerouslySetInnerHTML={{ __html: b.html }} />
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
      <FileNotes sid={sid} path={path} rel={rel} group={group} root={el} box={wrap} column={main} unit=".fb-blk" gutter deps={blocks} />
    </div>
  )
}

