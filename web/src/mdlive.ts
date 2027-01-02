// Live markdown for the text fields, the way Obsidian does it: the text stays
// markdown source, but it is drawn styled (bold bold, code in a box, headings
// big) and the markers (**, _, `, #…) show only while the caret is in that
// span or on that line. The field rebuilds its DOM from the text after each
// change and puts the caret back at the same character, so positions here are
// offsets into the text, where an image counts as its whole image link. A file
// (shared/files.ts) is one pill the same way: it cannot be edited, only removed or moved.
// So is a long paste (shared/pastes.ts); a click on it shows its text.
// An @ and a session's id (@7ef1aff9) shows as a pill with the session's critter and name
// (mention). Unlike a file pill, it stays text: the caret goes through it, and while the caret
// is in it, the pill shows its text to edit. A caret just before or after it leaves it a pill.

import { imageSize, imageToken, splitImages, type ImageSize } from '../../shared/images.ts'
import { fileToken, splitFiles } from '../../shared/files.ts'
import { pasteLabel, pasteToken, splitPastes } from '../../shared/pastes.ts'
import { currentMachine, idFrom, localId, machineOf, media, state } from './store.ts'
import { critterUrl } from './critterIcon.tsx'
import { highlight } from './highlight.ts'

// ---- text ↔ DOM ---------------------------------------------------------------

// size: its place has this size before it loads (the CSS sets the height, the attributes the shape).
export function imgNode(src: string, url?: string, size?: ImageSize | null): HTMLImageElement {
  const img = document.createElement('img')
  if (size) sizeImg(img, size)
  // Until it loads, its place pulses (styles.css).
  img.dataset.pending = ''
  const done = () => { delete img.dataset.pending }
  img.addEventListener('load', done, { once: true })
  img.addEventListener('error', done, { once: true })
  img.src = src
  img.className = 'ri-img'
  if (url) img.dataset.url = url
  else img.classList.add('loading')
  return img
}
export function sizeImg(img: HTMLImageElement, { w, h }: ImageSize) {
  img.width = w
  img.height = h
  img.dataset.size = `image ${w}x${h}`
}

const CLIP = '<svg class="icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 7.5l-5.3 5.3a3.2 3.2 0 01-4.5-4.5L8.6 2.9a2.1 2.1 0 013 3L6.3 11.2a1 1 0 01-1.5-1.5L9.5 5" /></svg>'

export function fileNode(name: string): HTMLElement {
  const s = document.createElement('span')
  s.className = 'ri-file'
  s.contentEditable = 'false'
  s.draggable = true
  s.dataset.file = name
  s.innerHTML = CLIP
  const t = document.createElement('span')
  t.className = 'ri-file-name'
  t.textContent = name
  const x = document.createElement('span')
  x.className = 'ri-file-x'
  x.setAttribute('role', 'button')
  x.setAttribute('aria-label', `Remove ${name}`)
  x.textContent = '\u00d7'
  s.append(t, x)
  return s
}

// A file on its way: a pill with a spinner and no text, until the upload is done (Inputs.tsx).
export function uploadNode(name: string): HTMLElement {
  const s = fileNode(name)
  delete s.dataset.file
  s.draggable = false
  s.classList.add('loading')
  s.dataset.uploading = name
  s.firstElementChild!.outerHTML = '<span class="ri-spin" aria-hidden="true"></span>'
  // How much of it is there (Inputs.tsx).
  const pct = document.createElement('span')
  pct.className = 'ri-file-pct'
  pct.textContent = '0%'
  s.querySelector('.ri-file-x')!.before(pct)
  s.querySelector('.ri-file-x')!.setAttribute('aria-label', `Stop the upload of ${name}`)
  return s
}

const PASTE = '<svg class="icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2h5l3 3v9H4z" /><path d="M9 2v3h3M6 8.5h4M6 11h4" /></svg>'

// The text of each paste pill.
export const pasteText = new WeakMap<HTMLElement, string>()

export function pasteNode(text: string): HTMLElement {
  const s = fileNode(pasteLabel(text))
  delete s.dataset.file
  s.classList.add('ri-paste')
  s.dataset.paste = ''
  s.firstElementChild!.outerHTML = PASTE
  s.querySelector('.ri-file-x')!.setAttribute('aria-label', 'Remove the pasted text')
  pasteText.set(s, text)
  return s
}

// Chrome cannot put the caret before a pill at the start of a line: it puts it at
// the end of the line above, and typing goes after the pill. A zero-width space
// before the pill (a gap) gives the caret a place there. A gap is not text.
const ZW = '\u200b'
const gaps = new WeakSet<Node>()
function gapNode(): Text {
  const t = document.createTextNode(ZW)
  gaps.add(t)
  return t
}
// The text of a text node, up to a DOM offset.
function textIn(t: Node, end?: number): string {
  const s = (t.textContent ?? '').slice(0, end)
  return gaps.has(t) ? s.replaceAll(ZW, '') : s
}
// The DOM offset in a text node for k characters of its text: in a gap, after its zero-width space.
function domOffset(t: Node, k: number): number {
  if (!gaps.has(t)) return k
  const s = t.textContent ?? ''
  let i = 0
  for (let c = 0; i < s.length && (c < k || s[i] === ZW); i++) if (s[i] !== ZW) c++
  return i
}

// An image, a file pill, an upload pill or a paste pill: one unit of the text.
const isPill = (n: Node): n is HTMLElement => n instanceof HTMLElement && (n.dataset.file != null || n.dataset.paste != null || n.dataset.uploading != null)
const isAtom = (n: Node): n is HTMLElement => n instanceof HTMLImageElement || isPill(n)

// The text a pill stands for. An upload pill stands for no text yet.
export const pillText = (n: HTMLElement) => n.dataset.paste != null ? pasteToken(pasteText.get(n) ?? '') : n.dataset.file != null ? fileToken(n.dataset.file) : ''

// The text a node stands for.
function textOf(n: Node, last: boolean): string {
  if (n.nodeType === Node.TEXT_NODE) return textIn(n)
  if (n instanceof HTMLImageElement) return n.dataset.url ? imageToken(n.dataset.url, imageSize(n.dataset.size ?? '')) : ''
  if (isPill(n)) return pillText(n)
  // The browser keeps a <br> at the very end so a final newline shows; it is not text.
  if (n.nodeName === 'BR') return last ? '' : '\n'
  let out = ''
  const kids = [...n.childNodes]
  // A browser may wrap new lines in <div>s; each starts a line.
  kids.forEach((k, i) => {
    const t = textOf(k, last && i === kids.length - 1)
    out += (out && !out.endsWith('\n') && /^(DIV|P)$/.test(k.nodeName) ? '\n' : '') + t
  })
  return out
}
export const fromDom = (el: HTMLElement) => textOf(el, true)

const span = (cls: string, ...kids: (Node | string)[]) => {
  const s = document.createElement('span')
  s.className = cls
  for (const k of kids) s.append(k)
  return s
}
const mark = (t: string, block = false) => span(block ? 'md-mark md-bmark' : 'md-mark', t)

// Inline spans, left to right. The text of a span is parsed again, so spans nest
// (**[a link](url)** and [**bold**](url)); the text of a code span stays plain.
const INLINE: [RegExp, string, number, number][] = [
  // pattern, class, length of the opening marker, of the closing one (link: computed)
  [/`[^`\n]+`/y, 'md-code', 1, 1],
  [/\*\*[^*\n]+?\*\*/y, 'md-strong', 2, 2],
  [/__[^_\n]+?__/y, 'md-strong', 2, 2],
  [/~~[^~\n]+?~~/y, 'md-strike', 2, 2],
  [/==(?=\S)[^=\n]*?\S==(?!=)/y, 'md-hl', 2, 2],
  [/\*[^*\s][^*\n]*?\*(?!\*)/y, 'md-em', 1, 1],
  [/_[^_\s][^_\n]*?_(?![\w])/y, 'md-em', 1, 1],
  [/\[[^\]\n]+\]\([^)\s]*\)/y, 'md-link', 1, 0],
]

// The session an @ mention names: an id of 8 hex digits, on the current machine first; or
// "<machine>~<id>" for a session on another machine (Mentions.tsx).
export function mentioned(id: string) {
  if (id.includes('~')) { const g = idFrom(currentMachine(), id); return state.sessions.find((x) => x.id === g) }
  const all = state.sessions.filter((x) => x.kind === 'worker' && localId(x.id) === id)
  return all.find((x) => machineOf(x.id) === currentMachine()) ?? all[0]
}
// A mention is a link with a kind ([name](session:<id>), from the @ menu), or @<id> in older text.
const MENTION = /\[([^\]\n]*)\]\(session:((?:[a-z0-9-]{1,40}~)?[0-9a-f]{8})\)|@([0-9a-f]{8})(?![\w-])/y
// The pill draws the critter and the name with CSS (styles.css: .md-mention), so they are not text.
// It says the session's current name, as the message does (util.ts: sessionLink).
function mention(text: string, i: number): [Node, number] | null {
  MENTION.lastIndex = i
  const m = MENTION.exec(text), s = m && mentioned(m[2] ?? m[3])
  if (!m || !s) return null
  const n = span('md-x md-mention', mark(m[0]))
  n.dataset.title = s.title
  n.dataset.sid = s.id
  n.style.setProperty('--critter', `url("${critterUrl(s.look)}")`)
  return [n, m[0].length]
}

function inline(text: string): Node[] {
  const out: Node[] = []
  let plain = ''
  const flush = () => { if (plain) out.push(document.createTextNode(plain)); plain = '' }
  let i = 0
  while (i < text.length) {
    let hit: Node | null = null
    if (text[i] === '[' || (text[i] === '@' && (i === 0 || !/[\w@.]/.test(text[i - 1])))) {
      const m = mention(text, i)
      // A gap (a zero-width space, not text) before a mention at the start of a line and after every
      // mention gives the caret a place there. The mention's own text is hidden, so to Chrome the place
      // just after the pill is the same as the place just before it: without the gap, what you typed
      // after a pill (at the end of a line, or with text after it) went in front of the mention.
      if (m) { flush(); if (i === 0) out.push(gapNode()); out.push(m[0], gapNode()); i += m[1]; continue }
    }
    // Markers only open at a word edge (so snake_case stays plain).
    if (i === 0 || !/\w/.test(text[i - 1]) || text[i] === '`' || text[i] === '[') {
      for (const [re, cls, a, b] of INLINE) {
        re.lastIndex = i
        const m = re.exec(text)
        if (!m) continue
        const s = m[0]
        if (cls === 'md-link') {
          const close = s.indexOf('](')
          hit = span('md-x md-link', mark('['), ...inline(s.slice(1, close)), mark(s.slice(close)))
        } else {
          const body = s.slice(a, s.length - b)
          hit = span(`md-x ${cls}`, mark(s.slice(0, a)), ...(cls === 'md-code' ? [body] : inline(body)), mark(s.slice(s.length - b)))
        }
        i += s.length
        break
      }
    }
    if (hit) { flush(); out.push(hit) } else plain += text[i++]
  }
  flush()
  return out
}

// In a list, the indent and the marker are boxes of a fixed number of columns (--n,
// styles.css), and a long line wraps under its own text (a hanging indent). "- " and "1. "
// are as wide as "10. ", so the text after each starts at the same place.
const MARKER = 4
// The open items of the list: where the text of each starts, in characters of the source
// and in columns on the screen. An indent that reaches an item's text lines up with it.
type Items = { chars: number; cols: number }[]
const indentCols = (items: Items, chars: number) => {
  const p = items.findLast((x) => x.chars <= chars)
  return p ? p.cols + chars - p.chars : chars
}
const hang = (cls: string, lead: number, ...kids: Node[]) => {
  const s = span(`md-line md-hang ${cls}`, ...kids)
  s.style.setProperty('--n', String(lead))
  // With text after the marker, the marker and the indent float (styles.css), each to its own column.
  if (!(s.lastChild instanceof Element && s.lastChild.classList.contains('md-cols'))) {
    s.classList.add('md-has-text')
    let left = lead
    for (const k of s.querySelectorAll<HTMLElement>(':scope > .md-cols')) {
      k.style.setProperty('--left', String(left))
      left -= Number(k.style.getPropertyValue('--n'))
    }
  }
  return s
}
const cols = (cls: string, t: string, n: number) => {
  const s = span(`md-cols ${cls}`, t)
  s.style.setProperty('--n', String(n))
  return s
}

function item(items: Items, cls: string, markerCls: string, indent: string, marker: string, text: string): { nodes: Node[]; list: Items } {
  const at = indentCols(items, indent.length), width = Math.max(MARKER, marker.length)
  return {
    nodes: [hang(cls, at + width, ...(indent ? [cols('', indent, at)] : []), cols(markerCls, marker, width), ...inline(text))],
    list: [...items.filter((x) => x.chars <= indent.length), { chars: indent.length + marker.length, cols: at + width }],
  }
}

// list: the open items, when the line before was a list item, or continued one.
function line(text: string, list: Items | null): { nodes: Node[]; list: Items | null } {
  let m: RegExpExecArray | null
  // A heading or a quote with no text yet always shows its marker (md-empty): with it hidden, the line
  // has no place for a caret, and a tap on it went to another line.
  if ((m = /^(#{1,6} )(.*)$/.exec(text))) return { nodes: [span(`md-x md-line md-h md-h${m[1].length - 1}${m[2] ? '' : ' md-empty'}`, mark(m[1], true), ...inline(m[2]))], list: null }
  // An unordered marker is drawn as a bullet off its line (styles.css).
  if ((m = /^(\s*)([-*+] )(.*)$/.exec(text)))
    return item(list ?? [], 'md-x md-li', 'md-bullet md-ul', m[1], m[2], m[3])
  if ((m = /^(\s*)(\d+[.)] )(.*)$/.exec(text)))
    return item(list ?? [], 'md-li', 'md-bullet md-ol', m[1], m[2], m[3])
  if (list && (m = /^([ \t]+)(\S.*)$/.exec(text))) {
    const at = indentCols(list, m[1].length)
    return { nodes: [hang('md-cont', at, cols('', m[1], at), ...inline(m[2]))], list }
  }
  if ((m = /^(> ?)(.*)$/.exec(text))) return { nodes: [span(`md-x md-line md-quote${m[2] ? '' : ' md-empty'}`, mark(m[1], true), ...inline(m[2]))], list: null }
  return { nodes: inline(text), list: null }
}

// A table (GFM): a head line with pipes, a delimiter line (|---|:--:|), then the lines with pipes
// after them. Away from the caret it is a grid (styles.css: .md-table); with the caret in it, its
// source, as Obsidian does. The pipes, the delimiter line, the spaces at the sides of a cell and the
// newlines between the lines are text in hidden spans, so the offsets do not change.

// The offsets of the pipes that split a row: not an escaped \|, not one in `code`.
function pipes(text: string): number[] {
  const out: number[] = []
  let code = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`') code = !code
    else if (text[i] === '|' && !code) out.push(i)
  }
  return out
}
// The cells of a row, as [start, end] offsets; a pipe at the start or end of the line closes no cell.
function cellsOf(text: string): [number, number][] {
  const ps = pipes(text)
  const edges = [-1, ...ps, text.length]
  const cells: [number, number][] = []
  for (let k = 0; k + 1 < edges.length; k++) cells.push([edges[k] + 1, edges[k + 1]])
  if (ps.length && !text.slice(0, ps[0]).trim()) cells.shift()
  if (ps.length && !text.slice(ps.at(-1)! + 1).trim()) cells.pop()
  return cells
}
const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
// The number of lines of the table that starts at lines[i], or 0.
function tableAt(lines: string[], i: number): number {
  const head = lines[i], delim = lines[i + 1]
  if (delim == null || !pipes(head).length || !delim.includes('|') || !DELIM.test(delim)) return 0
  if (cellsOf(head).length !== cellsOf(delim).length) return 0
  let n = 2
  while (i + n < lines.length && lines[i + n].trim() && pipes(lines[i + n]).length) n++
  return n
}
function tableRow(text: string, cls: string): HTMLElement {
  const tr = span(`md-tr ${cls}`)
  let at = 0
  for (const [a, b] of cellsOf(text)) {
    if (a > at) tr.append(mark(text.slice(at, a)))
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text.slice(a, b))!
    const td = span('md-td', ...(m[1] ? [mark(m[1])] : []), ...inline(m[2]), ...(m[3] ? [mark(m[3])] : []))
    tr.append(td)
    at = b
  }
  if (at < text.length) tr.append(mark(text.slice(at)))
  return tr
}
function table(lines: string[]): HTMLElement {
  const t = span('md-x md-table')
  lines.forEach((l, k) => {
    const tr = k === 1 ? span('md-tr md-tdelim', mark(l)) : tableRow(l, k ? '' : 'md-thead')
    if (k < lines.length - 1) tr.append(mark('\n'))
    t.append(tr)
  })
  return t
}

// A fenced code block: a line of ``` or ~~~ (with a language after it, or not), the code, and a closing
// fence of the same character, at least as long. With no closing fence, it goes to the end of the text, so
// it shows as code while you type it. Away from the caret, the fence lines are hidden (.md-mark, with their
// newlines) and the code shows in a box (styles.css: .md-fence); with the caret in it, the fences show too.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
// The number of lines of the code block that starts at lines[i] and if it is closed, or null.
function fenceAt(lines: string[], i: number): { rows: number; closed: boolean } | null {
  const m = FENCE.exec(lines[i])
  if (!m || (m[1][0] === '`' && m[2].includes('`'))) return null
  for (let j = i + 1; j < lines.length; j++) if (closes(lines[j], m[1])) return { rows: j - i + 1, closed: true }
  return { rows: lines.length - i, closed: false }
}
const closes = (line: string, open: string) => {
  const c = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
  return !!c && c[1][0] === open[0] && c[1].length >= open.length
}
// The code is highlighted in the language after the opening fence (highlight.ts), as in a message: the
// spans of highlight.js are plain text to the offsets. An empty last line has a gap, or it has no height.
function fence(lines: string[], closed: boolean): HTMLElement {
  const code = lines.slice(1, closed ? -1 : undefined)
  const b = span('md-x md-fence', mark(lines[0] + (code.length || closed ? '\n' : '')))
  const text = code.join('\n')
  if (text) {
    const lang = FENCE.exec(lines[0])![2].trim().split(/\s/)[0]
    const t = document.createElement('template')
    t.innerHTML = highlight(text, lang)
    b.append(t.content)
  }
  if (code.length && !code.at(-1)) b.append(gapNode())
  if (closed) b.append(mark((code.length ? '\n' : '') + lines.at(-1)))
  return b
}

// The images in the field stay the same elements: a new one loads its image again, which takes a moment
// on a phone, and until then the text beside it moves. One that did not load is made again.
// Nodes that already show the text stay too, and the result says if any changed: a phone's keyboard
// loses the word it works on when its node is replaced, and then corrects or spaces the wrong text.
export function render(el: HTMLElement, value: string, machine?: string): boolean {
  const had = [...el.querySelectorAll<HTMLImageElement>('img.ri-img[data-url]')].filter((x) => !x.complete || x.naturalWidth > 0)
  const image = (url: string, size: ImageSize | null) => {
    const i = had.findIndex((x) => x.dataset.url === url)
    return i < 0 ? imgNode(media(url, machine), url, size) : had.splice(i, 1)[0]
  }
  const nodes: Node[] = []
  // A list line (.md-hang) is a block as wide as the box. Until its line ends, what follows
  // it (an image, a pill, the text after one) goes inside it, so it stays on the same line.
  let open: HTMLElement | null = null
  const push = (...ns: Node[]) => { if (open) open.append(...ns); else nodes.push(...ns) }
  const pill = (n: HTMLElement) => {
    const prev = open ? open.lastChild : nodes.at(-1)
    if (!prev || isAtom(prev) || (prev.nodeType === Node.TEXT_NODE && prev.textContent!.endsWith('\n'))) push(gapNode())
    push(n)
  }
  // A list goes on past an image or a pill in one of its items.
  let list: Items | null = null
  for (const c of splitPastes(value)) {
    if ('paste' in c) { pill(pasteNode(c.paste)); continue }
    for (const r of splitImages(c.text)) {
      if ('url' in r) { push(image(r.url, r.size)); continue }
      for (const f of splitFiles(r.text)) {
        if ('file' in f) { pill(fileNode(f.file)); continue }
        const lines = f.text.split('\n')
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i]
          if (i) { open = null; nodes.push(document.createTextNode('\n')) }
          // The rest of an open list line is not the start of a line.
          if (open) { push(...inline(l)); continue }
          const code = fenceAt(lines, i)
          if (code) { nodes.push(fence(lines.slice(i, i + code.rows), code.closed)); i += code.rows - 1; list = null; continue }
          const rows = list ? 0 : tableAt(lines, i)
          if (rows) { nodes.push(table(lines.slice(i, i + rows))); i += rows - 1; continue }
          const out = line(l, list)
          nodes.push(...out.nodes)
          list = out.list
          const end = out.nodes.at(-1)
          if (end instanceof HTMLElement && end.classList.contains('md-hang')) open = end
        }
      }
    }
  }
  // A final newline needs something after it to show as a line. In an open code block, the block
  // has the line (a gap): a <br> after it made one more empty line under the block.
  const last = nodes.at(-1)
  if (value.endsWith('\n') && !(last instanceof HTMLElement && last.classList.contains('md-fence'))) nodes.push(document.createElement('br'))
  return patch(el, nodes)
}

// The classes that the caret and the selection set (activate), which a new node does not have.
const STATE = ['md-active', 'md-at-mark', 'ri-selected']
function same(a: Node, b: Node): boolean {
  if (a === b) return true
  if (a.nodeType === Node.TEXT_NODE && b.nodeType === Node.TEXT_NODE) return a.textContent === b.textContent && gaps.has(a) === gaps.has(b)
  // An image is the same only as the same element (render keeps those it can).
  if (!(a instanceof HTMLElement) || !(b instanceof HTMLElement) || a instanceof HTMLImageElement || a.nodeName !== b.nodeName) return false
  const attrs = (x: HTMLElement) => [...x.attributes].filter((t) => t.name !== 'class').map((t) => `${t.name}=${t.value}`).sort().join('\n')
  const classes = (x: HTMLElement) => [...x.classList].filter((c) => !STATE.includes(c)).sort().join(' ')
  return classes(a) === classes(b) && attrs(a) === attrs(b) && pasteText.get(a) === pasteText.get(b)
    && a.childNodes.length === b.childNodes.length && [...a.childNodes].every((k, i) => same(k, b.childNodes[i]))
}
// Put nodes in el, and keep those at its start and end that are the same. Returns true when el changed.
function patch(el: HTMLElement, nodes: Node[]): boolean {
  const old = [...el.childNodes]
  let a = 0, z = 0
  while (a < old.length && a < nodes.length && same(old[a], nodes[a])) a++
  while (z < old.length - a && z < nodes.length - a && same(old[old.length - 1 - z], nodes[nodes.length - 1 - z])) z++
  if (a + z === old.length && a + z === nodes.length) return false
  const after = old[old.length - z] ?? null
  for (const n of old.slice(a, old.length - z)) n.remove()
  for (const n of nodes.slice(a, nodes.length - z)) el.insertBefore(n, after)
  return true
}

// ---- caret ↔ offsets ------------------------------------------------------------

// The text offset of a DOM position inside el.
function offsetOf(el: HTMLElement, node: Node, off: number): number {
  let n = 0
  let found = -1
  const walk = (p: Node): boolean => {
    if (p === node && p.nodeType !== Node.TEXT_NODE) {
      // A position between children: count the children before it.
      for (let i = 0; i < off && i < p.childNodes.length; i++) n += textOf(p.childNodes[i], false).length
      found = n
      return true
    }
    if (p.nodeType === Node.TEXT_NODE) {
      if (p === node) { found = n + textIn(p, off).length; return true }
      n += textIn(p).length
      return false
    }
    if (p !== el && (isAtom(p) || p.nodeName === 'BR')) { if (p.contains(node)) { found = n; return true } n += textOf(p, false).length; return false }
    for (const k of p.childNodes) if (walk(k)) return true
    return false
  }
  walk(el)
  return found < 0 ? n : found
}

// The text offset of a range's start (a drop point), or of a node (a pill).
export const rangeOffset = (el: HTMLElement, r: Range) => offsetOf(el, r.startContainer, r.startOffset)
export const nodeOffset = (el: HTMLElement, n: Node) => offsetOf(el, n.parentNode!, [...n.parentNode!.childNodes].indexOf(n as ChildNode))

export function selectionOffsets(el: HTMLElement): [number, number] | null {
  const s = getSelection()
  if (!s?.rangeCount || !el.contains(s.anchorNode)) return null
  const r = s.getRangeAt(0)
  return [offsetOf(el, r.startContainer, r.startOffset), offsetOf(el, r.endContainer, r.endOffset)]
}

// The DOM position at a text offset. At the edge of a styled span, the caret
// goes outside it (after it), so typing after **bold** is not bold.
function positionAt(el: HTMLElement, target: number): [Node, number] {
  let n = 0
  let best: [Node, number] | null = null
  const walk = (p: Node): boolean => {
    if (p.nodeType === Node.TEXT_NODE) {
      const len = textIn(p).length
      if (target >= n && target <= n + len) {
        best = [p, domOffset(p, target - n)]
        // Prefer the start of the next text over the end of this one, unless this is the last.
        if (target < n + len) return true
      }
      n += len
      return false
    }
    if (p !== el && (isAtom(p) || p.nodeName === 'BR')) {
      const len = textOf(p, false).length
      if (target <= n && !best) { best = [p.parentNode!, [...p.parentNode!.childNodes].indexOf(p as ChildNode)]; return true }
      n += len
      if (target === n) best = [p.parentNode!, [...p.parentNode!.childNodes].indexOf(p as ChildNode) + 1]
      return false
    }
    for (const k of p.childNodes) if (walk(k)) return true
    return false
  }
  walk(el)
  const at: [Node, number] = best ?? [el, el.childNodes.length]
  // At an edge of a mention, the caret goes outside it: its text is hidden (display: none) while the
  // caret is not in it, and a caret in hidden text does not show.
  const [node, o] = at
  const m = node.nodeType === Node.TEXT_NODE ? node.parentElement?.closest('.md-mention') : null
  if (m && (o === 0 || o === node.textContent!.length)) return [m.parentNode!, [...m.parentNode!.childNodes].indexOf(m) + (o ? 1 : 0)]
  return at
}

export function rangeAt(el: HTMLElement, start: number, end = start): Range {
  const r = document.createRange()
  const [a, ao] = positionAt(el, start)
  r.setStart(a, ao)
  const [b, bo] = positionAt(el, end)
  r.setEnd(b, bo)
  return r
}

export function select(el: HTMLElement, start: number, end = start) {
  const s = getSelection()
  if (!s) return
  const r = rangeAt(el, start, end)
  // Show the markers there first: Safari moves a caret that is put in hidden text (display: none) to
  // the nearest text that shows, for example from "> " to the end of the line above.
  activate(el, r)
  s.removeAllRanges()
  s.addRange(r)
}

// The image just before or after a collapsed caret, and on which side of it the caret is.
function imageBesideCaret(el: HTMLElement): [HTMLImageElement, 'after' | 'before'] | null {
  const s = getSelection()
  if (!s?.rangeCount || !s.isCollapsed || !el.contains(s.anchorNode)) return null
  const n = s.anchorNode!, off = s.anchorOffset
  const text = n.nodeType === Node.TEXT_NODE
  const prev = text ? (off === 0 ? n.previousSibling : null) : n.childNodes[off - 1]
  const next = text ? (off === n.textContent?.length ? n.nextSibling : null) : n.childNodes[off]
  if (prev instanceof HTMLImageElement) return [prev, 'after']
  if (next instanceof HTMLImageElement) return [next, 'before']
  return null
}

const fontMetrics = new Map<string, { ascent: number; descent: number; x: number }>()
function metricsOf(font: string) {
  let m = fontMetrics.get(font)
  if (!m) {
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = font
    const t = ctx.measureText('x')
    m = { ascent: t.fontBoundingBoxAscent, descent: t.fontBoundingBoxDescent, x: t.actualBoundingBoxAscent }
    fontMetrics.set(font, m)
  }
  return m
}

// Beside an image the browser draws the caret as tall as the whole line. There,
// hide it (.ri-hide-caret) and show `fake` instead: the text's height, on the
// text's baseline, blinking the same way.
export function imageCaret(el: HTMLElement, fake: HTMLElement) {
  const at = document.activeElement === el ? imageBesideCaret(el) : null
  el.classList.toggle('ri-hide-caret', !!at)
  fake.hidden = !at
  if (!at) return
  const [img, side] = at
  const r = img.getBoundingClientRect(), st = getComputedStyle(img)
  const m = metricsOf(getComputedStyle(img.parentElement!).font)
  // vertical-align: middle puts the middle of the image's margin box half an x-height above the baseline.
  const baseline = (r.top - parseFloat(st.marginTop) + r.bottom + parseFloat(st.marginBottom)) / 2 + m.x / 2
  const box = fake.offsetParent!.getBoundingClientRect(), field = el.getBoundingClientRect()
  fake.hidden = baseline < field.top || baseline > field.bottom
  fake.style.left = `${(side === 'after' ? r.right : r.left - 1) - box.left}px`
  fake.style.top = `${baseline - m.ascent - box.top}px`
  fake.style.height = `${m.ascent + m.descent}px`
  // A caret that moves shows at once, then blinks.
  for (const a of fake.getAnimations()) a.currentTime = 0
}

// The caret, or the moving end of a selection (Shift with an arrow), before the
// zero-width space of a gap moves after it, so it does not stop there twice.
// The left arrow and Backspace in a gap act from before it, so they go past the
// zero-width space at once.
const inGap = (n: Node | null): n is Text => !!n && gaps.has(n) && n.textContent!.startsWith(ZW)
export function gapKey(e: KeyboardEvent) {
  const s = getSelection()
  if (!s || !inGap(s.focusNode) || s.focusOffset !== 1) return
  if (e.key === 'ArrowLeft' && e.shiftKey) s.extend(s.focusNode, 0)
  else if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && s.isCollapsed) s.collapse(s.focusNode, 0)
}

// A caret at the end of a list marker (or its indent) is drawn inside that
// fixed-width box, short of the text: put it after the box.
export function snapCaret(el: HTMLElement) {
  const s = getSelection()
  if (!s?.rangeCount) return
  // Just before a gap (at the end of the text before it, or between nodes) is the same place too.
  const f = s.focusNode, o = s.focusOffset
  const gap = inGap(f) && o === 0 ? f
    : f?.nodeType === Node.TEXT_NODE && o === f.textContent!.length ? f.nextSibling
    : f && f.nodeType !== Node.TEXT_NODE ? f.childNodes[o] : null
  if (inGap(gap) && !(f === gap && o === 1)) {
    if (s.isCollapsed) s.collapse(gap, 1)
    else s.extend(gap, 1)
    return
  }
  if (!s.isCollapsed) return
  const n = s.anchorNode
  if (n?.nodeType !== Node.TEXT_NODE || s.anchorOffset !== n.textContent?.length) return
  const box = n.parentElement
  if (!box?.classList.contains('md-cols') || !el.contains(box)) return
  s.collapse(box.parentNode!, [...box.parentNode!.childNodes].indexOf(box) + 1)
}

// Show the markers of the spans and lines that the selection (or the range it will be) touches.
export function activate(el: HTMLElement, to?: Range) {
  const s = getSelection()
  const r = to ?? (s?.rangeCount && el.contains(s.anchorNode) ? s.getRangeAt(0) : null)
  const on = new Set<Element>()
  if (r) {
    for (const n of [r.startContainer, r.endContainer]) {
      for (let p: Node | null = n; p && p !== el; p = p.parentNode) if (p instanceof Element && p.classList.contains('md-x')) on.add(p)
    }
    // A caret just before or after a span counts as in it, and in the spans that end or start with it
    // (**b** at the end of a list item). Not a mention: it stays a pill until the caret goes into it.
    const near = (p: Element) => p.classList.contains('md-x') && !p.classList.contains('md-mention') && !p.classList.contains('md-fence')
    if (r.collapsed && r.startContainer.nodeType === Node.TEXT_NODE) {
      const t = r.startContainer
      if (r.startOffset === 0) for (let p = t.previousSibling; p instanceof Element; p = p.lastChild) if (near(p)) on.add(p)
      if (r.startOffset === t.textContent?.length) for (let p = t.nextSibling; p instanceof Element; p = p.firstChild) if (near(p)) on.add(p)
    }
  }
  for (const x of el.querySelectorAll('.md-x')) x.classList.toggle('md-active', on.has(x))
  // A quote shows its "> " only while the caret is at it: in it, or just after it.
  const at = new Set<Element>()
  if (r) {
    for (const [n, off] of [[r.startContainer, r.startOffset], [r.endContainer, r.endOffset]] as const) {
      const p = n.parentElement
      if (p?.classList.contains('md-mark') && p.parentElement?.classList.contains('md-quote')) at.add(p.parentElement)
      const prev = n.nodeType === Node.TEXT_NODE && off === 0 ? n.previousSibling : n instanceof Element && n.classList.contains('md-quote') && off <= 1 ? n.firstChild : null
      if (prev instanceof Element && prev.classList.contains('md-mark') && prev.parentElement?.classList.contains('md-quote')) at.add(prev.parentElement)
    }
  }
  for (const x of el.querySelectorAll('.md-quote')) x.classList.toggle('md-at-mark', at.has(x))
  // The browser does not paint the selection on a file or paste pill (user-select: none) or on the
  // name of a mention pill (drawn by CSS): one in the selection gets ri-selected (styles.css).
  const sel = r && !r.collapsed ? r : null
  for (const x of el.querySelectorAll('.ri-file, .md-mention')) x.classList.toggle('ri-selected', !!sel && sel.intersectsNode(x))
}

// ---- markdown keys ----------------------------------------------------------------

// Cmd+B, I, E and Shift+X wrap the selection, or unwrap it (markers inside
// or just outside it count); with nothing selected, the caret lands inside.
// Cmd+K is not here: it opens the palette (Palette.tsx).
const WRAP: Record<string, [string, string]> = { b: ['**', '**'], i: ['_', '_'], e: ['`', '`'], x: ['~~', '~~'] }
export function wrapKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, value: string, s: number, t: number): { value: string; start: number; end: number } | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null
  const k = e.key.toLowerCase()
  if (!WRAP[k] || (k === 'x') !== e.shiftKey) return null
  const [a, b] = WRAP[k]
  if (value.slice(s - a.length, s) === a && value.slice(t, t + b.length) === b)
    return { value: value.slice(0, s - a.length) + value.slice(s, t) + value.slice(t + b.length), start: s - a.length, end: t - a.length }
  const sel = value.slice(s, t)
  if (sel.length >= a.length + b.length && sel.startsWith(a) && sel.endsWith(b))
    return { value: value.slice(0, s) + sel.slice(a.length, sel.length - b.length) + value.slice(t), start: s, end: t - a.length - b.length }
  const v = value.slice(0, s) + a + value.slice(s, t) + b + value.slice(t)
  return { value: v, start: s + a.length, end: t + a.length }
}

// Backspace and Delete with a caret, done here on the text: the browser deletes the
// hidden markers next to a character with it (Backspace on a space after a link took
// its "](url)" too). An image or a pill next to the caret is left to the browser, which
// removes the whole node; so is a field with an image that is still uploading.
const graphemes = new Intl.Segmenter()
// The length of the character (grapheme) before or after offset s; 0 at the edge.
function charAt(value: string, s: number, back: boolean): number {
  const segs = [...graphemes.segment(back ? value.slice(Math.max(0, s - 32), s) : value.slice(s, s + 32))]
  return (back ? segs.at(-1) : segs[0])?.segment.length ?? 0
}
// The text ranges of the images and pills.
const atomRanges = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('img, .ri-file')].filter(isAtom).map((a) => {
  const start = nodeOffset(el, a)
  return [start, start + textOf(a, false).length] as const
})
// The text ranges of the @ mentions. Backspace just after one, or Delete just before one, takes the
// whole mention, as the browser does with an image or a file pill. Before, it took one hidden
// character (the ")" of "[name](session:id)"), and the pill turned into its text. A mention that shows
// its text (md-active: the caret went into it with an arrow key) loses one character, to edit it.
const mentionRanges = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.md-mention:not(.md-active)')].map((m) => {
  const start = nodeOffset(el, m)
  return [start, start + textOf(m, false).length] as const
})
// Backspace on a phone that the browser can do itself: in plain text, with a character left before the
// one it takes, so no hidden marker is next to it. The keyboard then knows of the change.
export function plainBackspace(el: HTMLElement): boolean {
  const s = getSelection(), n = s?.anchorNode
  if (!s?.isCollapsed || !n || n.nodeType !== Node.TEXT_NODE || !el.contains(n) || gaps.has(n) || n.parentElement?.closest('.md-mark, .md-cols, .md-mention')) return false
  const t = n.textContent!.slice(0, s.anchorOffset)
  return charAt(t, t.length, true) < t.length && !t.endsWith('\n')
}
export function deleteKey(el: HTMLElement, value: string, s: number, t: number, back: boolean): { value: string; start: number; end: number } | null {
  if (s !== t || el.querySelector('img.loading')) return null
  const m = mentionRanges(el).find(([a, b]) => back ? b === s : a === s)
  if (m) return { value: value.slice(0, m[0]) + value.slice(m[1]), start: m[0], end: m[0] }
  const n = charAt(value, s, back)
  if (!n) return null
  const from = back ? s - n : s, to = from + n
  if (atomRanges(el).some(([a, b]) => from < b && to > a)) return null
  return { value: value.slice(0, from) + value.slice(to), start: from, end: from }
}

// The offset where the line with offset s starts. Not lastIndexOf('\n', s - 1) alone: at s = 0 that
// finds a newline at 0.
const lineStartOf = (value: string, s: number) => s ? value.lastIndexOf('\n', s - 1) + 1 : 0

// The code blocks of a field, as text offsets: the start of the opening fence, the start and the end
// of the code, and the end of the closing fence (of the code, when the block is not closed).
function fences(el: HTMLElement): { start: number; code: number; codeEnd: number; end: number }[] {
  return [...el.querySelectorAll<HTMLElement>('.md-fence')].map((f) => {
    const start = nodeOffset(el, f), end = start + textOf(f, false).length
    const first = f.firstChild!, last = f.lastChild!
    const code = start + textOf(first, false).length
    const close = last !== first && last instanceof HTMLElement && last.classList.contains('md-mark')
    return { start, code, codeEnd: close ? end - textOf(last, false).length : end, end }
  })
}

// Up into a code block from the line after it goes to its last line of code, and Down from the line
// before it to its first line, at the x of the caret. Away from the caret, the fence lines are hidden,
// so the browser went to a place on a fence line, and the fences then showed above the caret.
// Returns the new offset of the caret, or null to leave the key to the field.
export function fenceKey(el: HTMLElement, up: boolean): number | null {
  const sel = selectionOffsets(el)
  if (!sel || sel[0] !== sel[1]) return null
  const s = sel[0], value = fromDom(el)
  const f = fences(el).find((b) => up ? value[b.end] === '\n' && lineStartOf(value, s) === b.end + 1 : b.start > 0 && value.indexOf('\n', s) === b.start - 1)
  if (!f) return null
  const box = (o: number) => rangeAt(el, o).getClientRects()[0] as DOMRect | undefined
  // Only from the row of that line next to the block: a long line wraps.
  const here = box(s), edge = box(up ? f.end + 1 : f.start - 1)
  if (here?.height && edge?.height && Math.abs(here.top - edge.top) > 2) return null
  const a = up ? Math.max(f.code, value.lastIndexOf('\n', f.codeEnd - 1) + 1) : f.code
  const nl = value.indexOf('\n', f.code)
  const b = up ? f.codeEnd : nl < 0 || nl > f.codeEnd ? f.codeEnd : nl
  const col = s - lineStartOf(value, s)
  const fallback = Math.min(a + col, b)
  if (!here?.height) return fallback
  // The fences show once the caret is in the block, so find the place after they show.
  select(el, a)
  activate(el)
  const row = box(up ? b : a)
  if (!row?.height) return fallback
  const y = row.top + row.height / 2
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  let hit: Range | null = doc.caretRangeFromPoint?.(here.left, y) ?? null
  if (!hit) {
    const p = document.caretPositionFromPoint?.(here.left, y)
    if (p) { hit = document.createRange(); hit.setStart(p.offsetNode, p.offset) }
  }
  if (!hit || !el.contains(hit.startContainer)) return fallback
  return Math.min(Math.max(rangeOffset(el, hit), a), b)
}

// The left and right arrows with a caret, done here on the text: one character at a
// time, hidden markers too. The browser steps over hidden markers, so it could not stop
// after a link's ")" or before its "[". The caret steps over an image or a pill as a whole.
// Returns the new offset of the caret.
export function arrowKey(el: HTMLElement, value: string, s: number, t: number, back: boolean): number | null {
  if (s !== t || el.querySelector('img.loading')) return null
  // Into a code block from the line before or after it: into its code, as Up and Down do (fenceKey).
  const f = fences(el).find((b) => back ? s === b.end + 1 && value[b.end] === '\n' : b.start > 0 && s === b.start - 1 && value[s] === '\n')
  if (f) return back ? f.codeEnd : f.code
  const n = charAt(value, s, back)
  if (!n) return null
  const p = back ? s - n : s + n
  const atom = atomRanges(el).find(([a, b]) => a < p && p < b)
  return atom ? (back ? atom[0] : atom[1]) : p
}

// The closing fence for the line at lineStart, if that line opens a code block that is not closed.
// The lines are read from the start, so a closing fence does not count as an opening one.
function unclosed(value: string, lineStart: number): string | null {
  let open: string | null = null, mine = ''
  let pos = 0
  for (const l of value.split('\n')) {
    if (!open) {
      const m = FENCE.exec(l)
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) { open = m[1]; mine = pos === lineStart ? /^ */.exec(l)![0] + m[1] : '' }
    } else if (closes(l, open)) { open = null; mine = '' }
    pos += l.length + 1
  }
  return open && mine ? mine : null
}

// Enter, done here so the browser adds no extra line: in a list item it starts
// the next item (numbered ones count up); on an empty item it ends the list.
export function enterKey(value: string, s: number, t: number): { value: string; start: number; end: number } {
  // A paste pill is one unit in its line. Its token has lines of its own, and its last line (```) looked
  // like the opening fence of a code block, so Enter after a pill added a closing fence. Here, each
  // token is one run of characters of the same length, so the offsets stay the same.
  const flat = splitPastes(value).map((c) => 'paste' in c ? 'x'.repeat(pasteToken(c.paste).length) : c.text).join('')
  const lineStart = lineStartOf(flat, s)
  // At the end of the opening fence of a code block with no closing fence, Enter adds the closing
  // fence too, and the caret goes on the empty line between them.
  const close = s === t && (s === value.length || value[s] === '\n') ? unclosed(flat, lineStart) : null
  if (close) {
    const v = value.slice(0, s) + '\n\n' + close + value.slice(s)
    return { value: v, start: s + 1, end: s + 1 }
  }
  const m = /^(\s*)([-*+]|(\d+)([.)]))( \[[ x]\])? (.*)$/.exec(flat.slice(lineStart, s))
  let insert = '\n'
  if (m && s === t) {
    if (!m[6].trim() && value.slice(s, value.indexOf('\n', s) < 0 ? value.length : value.indexOf('\n', s)).trim() === '') {
      // An empty item: take its bullet off instead.
      return { value: value.slice(0, lineStart) + value.slice(s), start: lineStart, end: lineStart }
    }
    insert = `\n${m[1]}${m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2]}${m[5] ? ' [ ]' : ''} `
  }
  const v = value.slice(0, s) + insert + value.slice(t)
  return { value: v, start: s + insert.length, end: s + insert.length }
}
