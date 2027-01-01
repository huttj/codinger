// A markdown file in the Files tab (FileView.tsx), shown as a document: a column that is easy to
// read, its front matter as a small table, and an outline of its headings at the left when there is
// room. Comments and reactions on it work as in the chat (FileNotes.tsx): a draft of the session, with
// the passage as its quote, that goes to the agent with your next message, with the file's lines of
// the passage. Each top-level block of the file renders on its own, so each knows its lines.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lexer, type Token } from 'marked'
import { embedOf } from '../../../shared/media.ts'
import DOMPurify from 'dompurify'
import { marked } from '../util.ts'
import { FileNotes } from './FileNotes.tsx'
import { ChevronIcon, HideLeftIcon, ListIcon } from './Icons.tsx'
import { changed, machineOf, state, urlOf } from '../store.ts'
import { Splitter, useWidth } from './Splitter.tsx'
import { mfetch } from '../e2e.ts'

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
  // CSS that loads an address (url(), image-set()), and a place out of the text (fixed, sticky,
  // absolute), which could cover the rest of the document or Codinger's controls.
  const style = (el as HTMLElement).style
  if (style?.length) {
    for (let i = style.length - 1; i >= 0; i--) if (/url\(|image-set\(|image\(/i.test(style.getPropertyValue(style[i]))) style.removeProperty(style[i])
    if (/^(fixed|sticky|absolute)$/i.test(style.position)) style.removeProperty('position')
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
// with a row on each line. raw: it has HTML of its own. mermaid: the text of a ```mermaid block.
type Block = { line: number; end: number; html: string; items?: [number, number][]; table?: true; raw?: true; mermaid?: string; head?: string }
type Heading = { depth: number; text: string; id: string }
// The outline shows or hides for all documents. The folded sections of each document, in the outline
// and in the text, stay while the page is open.
const OUTLINE = 'codinger:md-outline'
const foldedOf = new Map<string, Set<string>>(), shutOf = new Map<string, Set<string>>()
const FOLD = '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5l4.5 4.5L6 12.5"/></svg>'

// A linked thumbnail of a video (a YouTube, Vimeo or X address): the player that a click loads in its
// place. Nothing loads from those sites before the click. vertical: a YouTube Short. post: the id of a
// post on X, whose video file the server finds (server/xvideo.ts), so that no script of X loads. When
// X does not give the server the file, X's own embed of the post shows.
const PLAY = '<span class="fb-play" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg></span>'
const OUT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>'
function playerOf(href: string): { src: string; vertical?: boolean } | { post: string } | null {
  let u: URL
  try { u = new URL(href) } catch { return null }
  const host = u.hostname.replace(/^(www|m|mobile)\./, '')
  const tweet = (host === 'x.com' || host === 'twitter.com') && /^\/[^/]+\/status\/(\d+)/.exec(u.pathname)?.[1]
  if (tweet) return { post: tweet }
  const embed = embedOf(href)
  return embed ? { src: `${embed}?autoplay=1`, vertical: /\/shorts\//.test(u.pathname) } : null
}
// The video of a post on X in place of its link: the file plays in a <video>, with a link to the post
// under it. With no video file (X refuses the server, or a network error), X's embed of the post shows
// (xEmbed); when X does not have the post, the link comes back with a note.
async function xPlayer(a: HTMLAnchorElement, post: string, machine: string) {
  const img = a.querySelector('img')
  const box = document.createElement('div')
  box.className = 'fb-xvideo'
  const v = document.createElement('video')
  v.className = 'fb-player'
  v.controls = true
  v.playsInline = true
  if (img?.src) v.poster = img.src
  if (img?.naturalWidth && img.naturalHeight) { v.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`; v.classList.toggle('vertical', img.naturalHeight > img.naturalWidth) }
  const link = document.createElement('a')
  link.className = 'fb-xlink'
  link.href = a.href
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.innerHTML = `View on X ${OUT}`
  box.append(v, link)
  a.replaceWith(box)
  const r = await mfetch(urlOf(`/api/x-video?post=${post}`, machine)).then((x) => x.json() as Promise<{ src: string | null; width?: number; height?: number }>).catch(() => null)
  if (!r?.src) {
    v.replaceWith(xEmbed(post, () => {
      box.replaceWith(a)
      a.insertAdjacentHTML('afterend', '<span class="fb-video-none">X does not show this post. The link opens it on X.</span>')
      a.classList.remove('fb-video')
      a.querySelector('.fb-play')?.remove()
    }))
    return
  }
  if (r.width && r.height) { v.style.aspectRatio = `${r.width} / ${r.height}`; v.classList.toggle('vertical', r.height > r.width) }
  v.src = urlOf(r.src, machine)
  void v.play().catch(() => { /* the controls start it */ })
}

// X's own embed of a post's video, in a frame: with maxWidth 1920 it shows only the player, as X's address
// /i/videos/tweet/<id> does. Its scripts run in the frame, on X's origin, and cannot read this page. In a
// browser that knows credentialless (Chrome), the frame has no cookies or storage from X's other pages.
// The frame sends its height, or that X does not have the post (none).
function xEmbed(post: string, none: () => void): HTMLIFrameElement {
  const f = document.createElement('iframe')
  f.className = 'fb-xembed'
  f.title = 'Post on X'
  f.referrerPolicy = 'no-referrer'
  f.setAttribute('credentialless', '')
  f.allow = 'fullscreen; encrypted-media; picture-in-picture'
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox')
  f.src = `https://platform.twitter.com/embed/Tweet.html?id=${post}&maxWidth=1920&dnt=true`
  let shown = false
  const onMessage = (e: MessageEvent) => {
    if (shown && !f.isConnected) { removeEventListener('message', onMessage); return }
    if (e.source !== f.contentWindow || e.origin !== 'https://platform.twitter.com') return
    shown = true
    const m = (e.data as { 'twttr.embed'?: { method?: string; params?: { height?: number }[] } } | null)?.['twttr.embed']
    const height = m?.params?.[0]?.height
    if (m?.method === 'twttr.private.resize' && typeof height === 'number' && height > 0) f.style.height = `${Math.min(height, 2000)}px`
    if (m?.method === 'twttr.private.no_results') { removeEventListener('message', onMessage); none() }
  }
  addEventListener('message', onMessage)
  return f
}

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
    const head = part.length === 1 && t.type === 'heading' ? headings[headings.length - 1].id : undefined
    let items: [number, number][] | undefined
    if (part.length === 1 && t.type === 'list') {
      let l = start
      items = t.items.map((it: { raw: string }) => { const a = l; l += it.raw.split('\n').length - 1; return [a, lastOf(a, it.raw)] as [number, number] })
    }
    blocks.push({
      line: start, end: lastOf(start, all), html, ...(items ? { items } : {}), ...(head ? { head } : {}),
      ...(part.length === 1 && t.type === 'table' ? { table: true } : {}), ...(part.some(hasHtml) ? { raw: true } : {}),
      ...(part.length === 1 && t.type === 'code' && /^mermaid\b/i.test(t.lang ?? '') ? { mermaid: t.text } : {}),
    })
  }
  return { front, blocks, headings }
}

// A ```mermaid block is a diagram: Mermaid (loaded on first use) draws it as SVG, and the document
// shows that SVG as an image. An SVG in an <img> runs no script, loads nothing and cannot style the
// page, so the diagram's own text and options (%%{init}%%) can do no harm there. Mermaid's light theme
// on a white card, so a copy of the diagram looks the same in a document with a white page.
type Drawn = { url: string; w: number; h: number } | { error: string }
let mermaidLib: Promise<typeof import('mermaid').default> | null = null
const drawn = new Map<string, Promise<Drawn>>()
let drawId = 0
function drawMermaid(src: string): Promise<Drawn> {
  let p = drawn.get(src)
  if (p) return p
  mermaidLib ??= import('mermaid').then(({ default: m }) => {
    m.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'default', htmlLabels: false, suppressErrorRendering: true,
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels', 'themeCSS'],
    })
    return m
  })
  p = mermaidLib.then(async (m) => {
    const id = `fb-mermaid-${++drawId}`
    try {
      const { svg } = await m.render(id, src)
      const box = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg)
      const w = Math.ceil(Number(box?.[1] ?? 600)), h = Math.ceil(Number(box?.[2] ?? 400))
      // A size of its own, so the image (and its copy) has one; Mermaid gives width="100%".
      const sized = svg.replace(/^<svg\b([^>]*?)\swidth="[^"]*"/, '<svg$1').replace(/^<svg\b/, `<svg width="${w}" height="${h}"`)
      return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`, w, h }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    } finally {
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })
  if (drawn.size >= 100) drawn.delete(drawn.keys().next().value!)
  drawn.set(src, p)
  return p
}

// The copy icons of a code block's button in the chat (AssistantMessage.tsx).
const COPY = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h.5"/></svg>'
const COPIED = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3 3 7-7"/></svg>'

// An image that shows, drawn as PNG (or JPEG for a JPEG file), at scale times its size. null: it has
// not loaded, or it comes from another site (the browser does not let the page read its pixels).
function pixels(img: HTMLImageElement, scale = 1): string | null {
  if (!img.complete || !img.naturalWidth) return null
  const c = document.createElement('canvas')
  c.width = Math.round(img.naturalWidth * scale)
  c.height = Math.round(img.naturalHeight * scale)
  const g = c.getContext('2d')
  if (!g) return null
  const jpeg = /\.jpe?g(?:$|[?&#%])|^data:image\/jpeg/i.test(img.currentSrc || img.src)
  if (jpeg || img.closest('.fb-mermaid')) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height) }
  g.drawImage(img, 0, 0, c.width, c.height)
  try { return c.toDataURL(jpeg ? 'image/jpeg' : 'image/png', .92) } catch { return null }
}

// A copy of a part of the document holds its images as data, not as addresses: the address of a
// file here works only on this machine (and behind Codinger's sign-in), and Google Docs gets an
// image from its address, from Google's servers. With the data, Google Docs, Gmail, Word and the
// Azure wiki take the images with the text. A diagram goes as a PNG at twice its size, with its own
// size, so it is sharp. An image that cannot be read (from another site) keeps its full address.
function imagesAsData(root: HTMLElement, part: DocumentFragment): string | null {
  const box = document.createElement('div')
  box.append(part)
  const imgs = [...box.querySelectorAll('img')]
  if (!imgs.length) return null
  const shown = new Map<string, HTMLImageElement>()
  for (const i of root.querySelectorAll('img')) shown.set(i.getAttribute('src') ?? '', i)
  for (const i of imgs) {
    const src = i.getAttribute('src') ?? ''
    const real = shown.get(src)
    const diagram = !!real?.closest('.fb-mermaid')
    const data = real && (src.startsWith('data:image/') && !src.startsWith('data:image/svg') ? src : pixels(real, diagram ? 2 : 1))
    if (data) {
      i.src = data
      if (diagram) { i.width = real.naturalWidth; i.height = real.naturalHeight }
    } else if (src) i.src = new URL(src, location.href).href
  }
  box.querySelectorAll('button').forEach((b) => b.remove())
  return box.innerHTML
}
function copyWithImages(root: HTMLElement, e: ClipboardEvent) {
  const sel = getSelection()
  if (!e.clipboardData || !sel || sel.isCollapsed || !sel.rangeCount) return
  const range = sel.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const html = imagesAsData(root, range.cloneContents())
  if (html == null) return
  e.clipboardData.setData('text/html', html)
  e.clipboardData.setData('text/plain', sel.toString())
  e.preventDefault()
}

// The whole document (the Copy button of the Files tab, FileView.tsx), as a copy of all of it.
export function copyDoc(root: HTMLElement): Promise<void> {
  const r = document.createRange()
  r.selectNodeContents(root)
  const box = document.createElement('div')
  const html = imagesAsData(root, r.cloneContents()) ?? (box.append(r.cloneContents()), box.querySelectorAll('button').forEach((b) => b.remove()), box.innerHTML)
  return navigator.clipboard.write([new ClipboardItem({
    'text/html': new Blob([html], { type: 'text/html' }),
    'text/plain': new Blob([root.innerText], { type: 'text/plain' }),
  })])
}

// The diagram in a block, for its text (b.mermaid), with a button that copies it as a PNG image.
async function showDiagram(blk: HTMLElement, src: string) {
  const d = await drawMermaid(src)
  if (!blk.isConnected || (blk.dataset.diagram === src && blk.querySelector('.fb-mermaid, .fb-mermaid-error'))) return
  blk.dataset.diagram = src
  if ('error' in d) {
    const note = document.createElement('div')
    note.className = 'fb-mermaid-error'
    note.textContent = `Mermaid could not draw this diagram: ${d.error.split('\n')[0]}`
    blk.append(note)
    return
  }
  const wrap = document.createElement('div')
  wrap.className = 'fb-mermaid'
  const img = new Image(d.w, d.h)
  img.src = d.url
  img.alt = 'Diagram'
  const b = document.createElement('button')
  b.className = 'code-copy'
  b.innerHTML = COPY
  b.setAttribute('aria-label', 'Copy the diagram as an image')
  let t = 0
  b.addEventListener('click', (e) => {
    e.stopPropagation()
    const png = new Promise<Blob>((ok, no) => {
      const url = pixels(img, 2)
      if (!url) return no(new Error('The diagram has not loaded'))
      void mfetch(url).then((r) => r.blob()).then(ok, no)
    })
    void navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => {
      b.innerHTML = COPIED
      b.classList.add('on')
      clearTimeout(t)
      t = window.setTimeout(() => { b.innerHTML = COPY; b.classList.remove('on') }, 1200)
    })
  })
  wrap.append(img, b)
  blk.replaceChildren(wrap)
}

type Props = {
  sid: string; path: string; rel: string; group?: string; text: string; line?: number; at: number
  url(p: string): string; dir: string; onLink(href: string): void
}

export function MdDoc({ sid, path, rel, group, text, line, at, url, dir, onLink }: Props) {
  const el = useRef<HTMLElement>(null)
  const { front, blocks, headings } = useMemo(() => parse(text, (p) => url(inDir(dir, p))), [text, dir])
  useEffect(() => { if (el.current) fixLinks(el.current, onLink) }, [text])
  useEffect(() => {
    const root = el.current
    if (!root) return
    const copy = (e: ClipboardEvent) => copyWithImages(root, e)
    // A click on an image shows it full size in the chat's viewer (Lightbox.tsx), with the document's other images.
    const zoom = (e: MouseEvent) => {
      const img = (e.target as Element).closest?.('img')
      if (!img || img.closest('a') || !img.src) return
      const els = [...root.querySelectorAll<HTMLImageElement>('.fb-blk:not(.shut) img')].filter((x) => !x.closest('a') && x.src)
      e.preventDefault()
      state.lightbox = { items: els.map((el) => ({ src: el.src, el })), start: Math.max(0, els.indexOf(img)) }
      changed()
    }
    root.addEventListener('copy', copy)
    root.addEventListener('click', zoom)
    return () => { root.removeEventListener('copy', copy); root.removeEventListener('click', zoom) }
  }, [])
  useEffect(() => {
    el.current?.querySelectorAll<HTMLElement>('.fb-blk').forEach((b, i) => { const src = blocks[i]?.mermaid; if (src) void showDiagram(b, src) })
  }, [blocks])
  // Linked thumbnails of videos get a play button; a click puts the player in place of the link.
  useLayoutEffect(() => {
    for (const a of el.current?.querySelectorAll<HTMLAnchorElement>('.fb-blk a[href]:not(.fb-video)') ?? []) {
      if (a.children.length !== 1 || a.firstElementChild?.tagName !== 'IMG' || !playerOf(a.href)) continue
      a.classList.add('fb-video')
      a.insertAdjacentHTML('beforeend', PLAY)
    }
  }, [blocks])
  useEffect(() => {
    const root = el.current
    if (!root) return
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.<HTMLAnchorElement>('a.fb-video')
      // Cmd+click or Ctrl+click opens the post in a new tab, as a link does.
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
      const p = playerOf(a.href)
      if (!p) return
      e.preventDefault()
      if ('post' in p) { void xPlayer(a, p.post, machineOf(sid)); return }
      const f = document.createElement('iframe')
      f.className = `fb-player${p.vertical ? ' vertical' : ''}`
      f.src = p.src
      f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
      f.allowFullscreen = true
      f.setAttribute('aria-label', a.querySelector('img')?.alt || 'Video')
      a.replaceWith(f)
    }
    root.addEventListener('click', click)
    return () => root.removeEventListener('click', click)
  }, [sid])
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
  // right of the text when there is room, and float over the text when not.
  const wrap = useRef<HTMLDivElement>(null), main = useRef<HTMLDivElement>(null)
  const blockEls = (a: number, b: number) => [...el.current?.querySelectorAll<HTMLElement>('.fb-blk') ?? []]
    .filter((x) => Number(x.dataset.end) >= a && Number(x.dataset.line) <= b)

  // The outline: the heading you read now is the last one above the top of the view.
  const outline = headings.filter((h) => h.depth <= 3)
  const top = Math.min(...outline.map((h) => h.depth))
  // The sections that fold in the outline: those of the top level, or of the level under a single title.
  const lead = outline.filter((h) => h.depth === top).length === 1 && outline.some((h) => h.depth > top)
    ? Math.min(...outline.filter((h) => h.depth > top).map((h) => h.depth)) : top
  const parentOf = new Map<string, string>()
  const hasKids = new Set<string>()
  for (let i = 0, cur: string | null = null; i < outline.length; i++) {
    const h = outline[i]
    if (h.depth <= lead) cur = h.depth === lead ? h.id : null
    else if (cur) { parentOf.set(h.id, cur); hasKids.add(cur) }
  }
  const [folded, setFolded] = useState<Set<string>>(() => new Set(foldedOf.get(path)))
  useEffect(() => { setFolded(new Set(foldedOf.get(path))) }, [path])
  const fold = (id: string) => setFolded((o) => {
    const n = new Set(o)
    if (!n.delete(id)) n.add(id)
    foldedOf.set(path, n)
    return n
  })
  const allFolded = hasKids.size > 0 && [...hasKids].every((id) => folded.has(id))
  const foldAll = () => { const n = new Set(allFolded ? [] : hasKids); foldedOf.set(path, n); setFolded(n) }
  // The sections folded in the text: the blocks after the heading, up to the next heading of its level or above.
  const [shut, setShut] = useState<Set<string>>(() => new Set(shutOf.get(path)))
  useEffect(() => { setShut(new Set(shutOf.get(path))) }, [path])
  const setShutTo = (f: (o: Set<string>) => Set<string>) => setShut((o) => { const n = f(o); shutOf.set(path, n); return n })
  const depthOf = new Map(outline.map((h) => [h.id, h.depth]))
  const sectionOf: (string | null)[] = []
  for (let i = 0, cur: string | null = null; i < blocks.length; i++) {
    const d = blocks[i].head ? depthOf.get(blocks[i].head!) ?? 9 : 9
    if (d <= lead) { sectionOf.push(null); cur = d === lead && outline.length >= 2 ? blocks[i].head! : null } else sectionOf.push(cur)
  }
  const sections = new Set(sectionOf.filter((x): x is string => !!x))
  // The folded section that holds the line a link shows: it opens first.
  const lineAt = line ? blocks.findIndex((x) => x.end >= line && x.line <= line) : -1
  const lineShut = lineAt >= 0 && sectionOf[lineAt] && shut.has(sectionOf[lineAt]!) ? sectionOf[lineAt] : null
  // A link to a line (from a sent comment, or a path with :line) shows its block.
  useLayoutEffect(() => {
    if (!line) return
    const b = blockEls(line, line)[0]
    if (!b) return
    if (lineShut) { open(lineShut); return }
    b.scrollIntoView({ block: 'center' })
    b.classList.remove('flash')
    void b.offsetWidth
    b.classList.add('flash')
  }, [line, at, blocks, lineShut])
  const open = (id: string | null | undefined) => { if (id && shut.has(id)) setShutTo((o) => { const n = new Set(o); n.delete(id); return n }) }
  // Each section's heading gets a button that folds it (the heading's HTML comes from the file, so the button goes in after it renders).
  useLayoutEffect(() => {
    el.current?.querySelectorAll<HTMLElement>('.fb-blk').forEach((b, i) => {
      const id = blocks[i]?.head
      const h = b.firstElementChild
      let btn = h?.querySelector<HTMLButtonElement>(':scope > .fb-fold') ?? null
      if (!h || !id || !sections.has(id)) { btn?.remove(); return }
      if (!btn) {
        btn = document.createElement('button')
        btn.className = 'fb-fold'
        btn.innerHTML = FOLD
        btn.dataset.pid = 'md-fold-section'
        h.append(btn)
      }
      btn.dataset.fold = id
      btn.classList.toggle('open', !shut.has(id))
      btn.setAttribute('aria-expanded', String(!shut.has(id)))
      btn.setAttribute('aria-label', shut.has(id) ? 'Open the section' : 'Fold the section')
    })
  })
  useEffect(() => {
    const root = el.current
    if (!root) return
    const click = (e: MouseEvent) => {
      const id = (e.target as Element).closest<HTMLElement>('.fb-fold')?.dataset.fold
      if (!id) return
      e.preventDefault()
      setShutTo((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n })
    }
    root.addEventListener('click', click)
    return () => root.removeEventListener('click', click)
  }, [path])
  const shutAll = sections.size > 0 && [...sections].every((id) => shut.has(id))
  const [shown, setShown] = useState(() => localStorage.getItem(OUTLINE) !== '0')
  // The outline's width: a drag on its left edge changes it, for all documents; at most half the pane.
  const [navW, setNavW] = useWidth('md-outline', 300)
  const maxW = Math.max(240, (wrap.current?.clientWidth ?? 1200) / 2)
  const show = (on: boolean) => { localStorage.setItem(OUTLINE, on ? '1' : '0'); setShown(on) }
  const [here, setHere] = useState<string | null>(null)
  const headingEl = (id: string) => el.current?.querySelector<HTMLElement>(`[id="${CSS.escape(`md-${id}`)}"]`)
  useEffect(() => {
    const scroller = el.current?.closest('.fb-content')
    if (!scroller || outline.length < 2) return
    const look = () => {
      const y = scroller.getBoundingClientRect().top + 24
      let cur: string | null = null
      for (const h of outline) { const e = headingEl(h.id); if (e && e.getClientRects().length && e.getBoundingClientRect().top <= y) cur = h.id }
      setHere(cur ?? outline[0].id)
    }
    look()
    scroller.addEventListener('scroll', look, { passive: true })
    return () => scroller.removeEventListener('scroll', look)
  }, [blocks, shut])
  // The heading you read now in the outline: its section's heading when the section is folded.
  const mark = here && parentOf.has(here) && folded.has(parentOf.get(here)!) ? parentOf.get(here)! : here
  // A heading from the outline: images above it can load while the text scrolls and move it down, so
  // at the end of the scroll it scrolls again, until it is at the top.
  const goTo = (id: string) => {
    const i = blocks.findIndex((b) => b.head === id)
    const sec = sectionOf[i]
    const scroller = el.current?.closest<HTMLElement>('.fb-content')
    const go = (tries: number, smooth: boolean) => {
      const h = headingEl(id)
      if (!h || !scroller) return
      h.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' })
      if (!tries) return
      const t0 = Date.now()
      const end = () => {
        if (Date.now() - t0 > 2500) return
        const off = h.getBoundingClientRect().top - scroller.getBoundingClientRect().top - parseFloat(getComputedStyle(h).scrollMarginTop || '0')
        if (Math.abs(off) > 2) go(tries - 1, false)
      }
      if (smooth) scroller.addEventListener('scrollend', end, { once: true })
      else requestAnimationFrame(() => requestAnimationFrame(end))
    }
    if (sec && shut.has(sec)) { open(sec); requestAnimationFrame(() => go(3, false)) }
    else go(3, true)
  }
  const nav = useRef<HTMLElement>(null)
  // The outline is as tall as what shows of the pane, less its top and bottom gaps.
  useLayoutEffect(() => {
    const scroller = el.current?.closest<HTMLElement>('.fb-content'), n = nav.current
    if (!scroller || !n) return
    const fit = () => { n.style.maxHeight = `${Math.max(120, scroller.clientHeight - 40)}px` }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [shown, outline.length >= 2])
  useEffect(() => {
    // Not scrollIntoView: it would stop a smooth scroll of the text.
    const n = nav.current, a = mark && n?.querySelector<HTMLElement>(`[data-id="${CSS.escape(mark)}"]`)
    if (!n || !a) return
    const r = a.getBoundingClientRect(), b = n.getBoundingClientRect()
    if (r.top < b.top) n.scrollTop -= b.top - r.top + 8
    else if (r.bottom > b.bottom) n.scrollTop += r.bottom - b.bottom + 8
  }, [mark])

  return (
    <div ref={wrap} className="fb-doc-wrap">
      <div ref={main} className="fb-doc-main">
      {outline.length >= 2 && (shown ? (
        <>
        <Splitter width={Math.min(navW, maxW)} setWidth={setNavW} min={180} max={maxW} initial={300} reverse onClick={() => show(false)} tip="Drag to resize · click to hide" />
        <nav ref={nav} className="fb-outline" data-pid="md-outline" aria-label="Outline" style={{ width: Math.min(navW, maxW) }}>
          <div className="fb-outline-head">
            <span className="fb-outline-title">Contents</span>
            {hasKids.size > 0 && (
              <button className="fb-outline-all" data-pid="md-outline-fold-all" onClick={foldAll}>{allFolded ? 'Open all' : 'Fold all'}</button>
            )}
            {sections.size > 0 && (
              <button className="fb-outline-all" data-pid="md-text-fold-all" onClick={() => setShutTo(() => new Set(shutAll ? [] : sections))}>{shutAll ? 'Open text' : 'Fold text'}</button>
            )}
            <button className="icon-btn" data-pid="md-outline-hide" aria-label="Hide the contents" onClick={() => show(false)}><HideLeftIcon size={14} /></button>
          </div>
          {outline.map((h) => {
            const p = parentOf.get(h.id)
            if (p && folded.has(p)) return null
            const kids = hasKids.has(h.id)
            return (
              <div key={h.id} className="fb-outline-row">
                {kids
                  ? <button className={`fb-outline-fold${folded.has(h.id) ? '' : ' open'}`} aria-label={folded.has(h.id) ? 'Open the section' : 'Fold the section'}
                      aria-expanded={!folded.has(h.id)} style={{ left: (h.depth - top) * 12 }} onClick={() => fold(h.id)}><ChevronIcon size={12} /></button>
                  : null}
                <a href={`#${h.id}`} data-id={h.id} className={`${mark === h.id ? 'on' : ''}${h.depth === lead && hasKids.size ? ' sec' : ''}`}
                  style={{ paddingLeft: 22 + (h.depth - top) * 12 }}
                  onClick={(e) => { e.preventDefault(); goTo(h.id) }}>{h.text}</a>
              </div>
            )
          })}
        </nav>
        </>
      ) : (
        <div className="fb-outline-closed">
          <button className="icon-btn" data-pid="md-outline-show" aria-label="Show the contents" onClick={() => show(true)}><ListIcon size={15} /></button>
        </div>
      ))}
      <article ref={el} className="md fb-doc" data-pid="md-doc">
        {front && front.length > 0 && (
          <dl className="fb-front" data-pid="md-front-matter">
            {front.map(([k, v], i) => <Fragment key={i}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
          </dl>
        )}
        {blocks.map((b, i) => (
          <Fragment key={`${i}:${b.line}`}>
            <div className={`fb-blk${b.raw ? ' fb-raw' : ''}${sectionOf[i] && shut.has(sectionOf[i]!) ? ' shut' : ''}`} data-line={b.line} data-end={b.end} dangerouslySetInnerHTML={{ __html: b.html }} />
          </Fragment>
        ))}
        {!blocks.length && !front?.length && <p className="muted">This file is empty.</p>}
      </article>
      </div>
      <FileNotes sid={sid} path={path} rel={rel} group={group} root={el} box={wrap} column={el} unit=".fb-blk" gutter deps={blocks} />
    </div>
  )
}

