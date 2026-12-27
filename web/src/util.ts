import { imageSize } from '../../shared/images.ts'
import { Marked, type TokenizerAndRendererExtension } from 'marked'
import { markedHighlight } from 'marked-highlight'
import { highlight } from './highlight.ts'
import DOMPurify from 'dompurify'
import type { ImageRef } from '../../shared/types.ts'
import { MEDIA_URL, embedOf, mediaKind } from '../../shared/media.ts'
import { api, here, localId, machineOf, media, pageSandbox, state } from './store.ts'
import { mentioned } from './mdlive.ts'
import { critterUrl } from './critterIcon.tsx'
import { sessionUrl } from './url.ts'
import { ICON_CODE } from '../../shared/lucidetext.ts'
import { allIcons, textIcon } from './lucide.ts'

export const marked = new Marked(
  markedHighlight({ emptyLangClass: 'hljs', langPrefix: 'hljs language-', highlight: (code, lang) => linkUrls(highlight(code, lang)) }),
  { gfm: true, breaks: false },
  {
    renderer: {
      codespan: urlCode,
      image: ({ href, text }) => mediaHtml(href, text),
      link(token) { return sessionLink(token.href, this.parser.parseInline(token.tokens)) },
    },
    extensions: [highlightMark(), mention(), icon()],
  },
)

// @7ef1aff9, an @ and a session's id, names that session (as you put it in with the @ menu,
// Mentions.tsx): a link with its critter and name, which shows it on a click (main.tsx), as a
// session link does. An id that names no session stays text. The critter is a background, not an
// <img>, so the image viewer (Lightbox.tsx) and the style of images in your messages leave it alone.
function mention(): TokenizerAndRendererExtension {
  return {
    name: 'mention',
    level: 'inline',
    start: (src) => { const m = /(?:^|[^\w@.])@[0-9a-f]{8}(?![\w-])/.exec(src); return m ? m.index + m[0].indexOf('@') : undefined },
    tokenizer(src) {
      const m = /^@([0-9a-f]{8})(?![\w-])/.exec(src)
      const s = m && mentioned(m[1])
      if (!m || !s) return
      return { type: 'mention', raw: m[0], id: m[1], title: s.title, icon: critterUrl(s.look), href: sessionUrl(s.id, s) }
    },
    renderer(token) {
      return `<a class="session-link has-critter" href="${escapeHtml(token.href)}" data-session="${token.id}">${critterAnd(token.icon, escapeHtml(token.title))}</a>`
    },
  }
}

// :lucide-circle-check: is that Lucide icon (lucide.ts). In code it stays text.
function icon(): TokenizerAndRendererExtension {
  return {
    name: 'icon',
    level: 'inline',
    start: (src) => { const i = src.indexOf(':lucide-'); return i < 0 ? undefined : i },
    tokenizer(src) {
      const m = ICON_CODE.exec(src)
      if (m?.index === 0) return { type: 'icon', raw: m[0], id: m[1] }
    },
    renderer: (token) => textIcon(token.id),
  }
}

// ==text== is a highlight, as in Obsidian. A colour emoji right after the opening == gives
// its colour (==🔴text==); with none it is yellow. "a == b" and "x === y" stay plain text.
const MARK_COLORS: Record<string, string> = { '🔴': 'red', '🟠': 'orange', '🟡': 'yellow', '🟢': 'green', '🔵': 'blue', '🟣': 'purple' }
function highlightMark(): TokenizerAndRendererExtension {
  return {
    name: 'highlightMark',
    level: 'inline',
    start: (src) => { const i = src.indexOf('=='); return i < 0 ? undefined : i },
    tokenizer(src) {
      const m = /^==(?=\S)((?:[^\n=]|=(?!=))*?\S)==(?!=)/.exec(src)
      if (!m) return
      const c = /^(\p{Extended_Pictographic})\uFE0F?/u.exec(m[1])
      const color = c && MARK_COLORS[c[1]]
      const text = color ? m[1].slice(c[0].length) : m[1]
      return { type: 'highlightMark', raw: m[0], color: color || 'yellow', tokens: this.lexer.inlineTokens(text) }
    },
    renderer(token) { return `<mark class="hl hl-${token.color}">${this.parser.parseInline(token.tokens!)}</mark>` },
  }
}

// A web URL in inline code is a link too (the hook below opens it in a new tab). In a path,
// a line can break after each "/" (a <wbr>), so a long path in a table cell wraps there.
function urlCode({ text }: { text: string }): string | false {
  if (/^https?:\/\/\S+$/i.test(text)) return `<a href="${escapeHtml(text).replace(/"/g, '&quot;')}"><code>${escapeHtml(text)}</code></a>`
  return text.includes('/') && `<code>${escapeHtml(text).replace(/\/(?=.)/g, '/<wbr>')}</code>`
}

// [title](session:<id>) names another session; a click shows it (main.tsx). DOMPurify
// drops a session: href, so the id goes in a data attribute. The link says the session's current
// name, whatever its title says; the title shows only for a session that this machine does not know.
// A link to a session that this machine knows has its critter before the name, as an @ mention has.
const critterSpan = (url: string) => `<span class="session-link-critter" style="background-image: url('${url}')"></span>`
// The critter and the first word of the name, in a span that does not wrap: a line can break
// in the name, but never between the critter and the name. The first word ends at the first
// space that is outside every tag of the name's HTML.
function critterAnd(url: string, html: string): string {
  let depth = 0, i = 0
  for (; i < html.length; i++) {
    const c = html[i]
    if (c === '<') {
      const end = html.indexOf('>', i)
      if (end < 0) break
      const tag = html.slice(i, end + 1)
      if (tag.startsWith('</')) depth--
      else if (!tag.endsWith('/>') && !/^<(br|wbr|img)\b/i.test(tag)) depth++
      i = end
    } else if (depth === 0 && /\s/.test(c)) break
  }
  return `<span class="session-link-lead">${critterSpan(url)}${html.slice(0, i)}</span>${html.slice(i)}`
}
// "<machine>~<id>": a session on another machine (server/remotemail.ts).
const SESSION_HREF = /^session:((?:[a-z0-9-]{1,40}~)?[\w.-]+)$/
const linkedSession = (id: string) => id.includes('~') ? state.sessions.find((x) => x.id === here(id))
  : state.sessions.find((x) => localId(x.id) === id) ?? (id.length >= 6 ? state.sessions.find((x) => localId(x.id).startsWith(id)) : undefined)
function sessionLink(href: string, html: string): string | false {
  const id = SESSION_HREF.exec(href)?.[1]
  if (!id) return false
  const s = linkedSession(id)
  const said = html.replace(/<[^>]*>/g, '').trim()
  // The session's own address, so that Cmd+click and a middle click open it in a new tab, as on any link.
  return `<a class="session-link${s ? ' has-critter' : ''}" href="${s ? escapeHtml(sessionUrl(s.id, s)) : '#'}" data-session="${id}">${s ? critterAnd(critterUrl(s.look), escapeHtml(s.title)) : said ? html : escapeHtml(id)}</a>`
}

// The names and looks that the session links and @ mentions of a text show now: a component that
// keeps the HTML of the text makes it again when this changes (a rename, a new look).
export function linkedNames(md: string): string {
  return [...md.matchAll(/\bsession:([\w.~-]+)|@([0-9a-f]{8})(?![\w-])/g)]
    .map((m) => { const s = m[1] ? linkedSession(m[1]) : mentioned(m[2]); return s ? `${s.title}\n${JSON.stringify(s.look ?? null)}` : '' }).join('\n')
}

// A suggested answer of an <ask> shows as plain text in a chip (a button): each markdown link
// in it shows as its text, and a session link as the session's current name.
export function linkText(s: string): string {
  return s.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, text: string, href: string) => {
    const id = SESSION_HREF.exec(href)?.[1]
    return (id && linkedSession(id)?.title) || text.trim() || id || href
  })
}

// So is a web URL in a code block: in the text between the highlighter's tags, up to a
// quote or a bracket (raw or escaped), without punctuation at its end.
const URL_IN_CODE = /(<[^>]*>)|https?:\/\/(?:(?!&quot;|&#39;|&#x27;|&lt;|&gt;)[^\s<>"'`])+/g
function linkUrls(html: string): string {
  return html.replace(URL_IN_CODE, (m, tag?: string) => {
    if (tag) return tag
    const url = m.replace(/[.,;:!?)\]]+$/, '')
    return `<a href="${url}">${url}</a>${m.slice(url.length)}`
  })
}

// Lucide file-text, the icon of a document's card.
const DOC_ICON = '<svg class="media-doc-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>'

// A markdown image that is not one: a video, audio, a PDF, a page or another file an agent
// kept (server/media.ts), or a YouTube or Vimeo address. false: a plain image.
function mediaHtml(href: string, alt: string): string | false {
  const src = escapeHtml(href).replace(/"/g, '&quot;'), label = escapeHtml(alt).replace(/"/g, '&quot;')
  const embed = embedOf(href)
  if (embed) return `<iframe class="media-frame media-embed" src="${embed}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen aria-label="${label}"></iframe>`
  // A markdown file (server/media.ts keeps its full path): a card that opens it as a document in the
  // Files tab (AssistantMessage.tsx useReveal takes the click on a local link).
  if (/^[/~]/.test(href) && /\.(md|markdown)$/i.test(href)) {
    const name = escapeHtml(href.split('/').pop() ?? href)
    return `<a class="media-doc" href="${src}">${DOC_ICON}<span class="media-doc-text"><span class="media-doc-title">${escapeHtml(alt || name)}</span><span class="media-doc-name">${name}</span></span></a>`
  }
  // A local path not kept yet: while the message streams in, or no such file. (/m/<machine>/api/…:
  // a file of another machine, on the hub.)
  if (!/^(https?:|data:|\/api\/|\/m\/[^/]+\/api\/)/i.test(href)) return `<span class="media-missing">${escapeHtml(alt || href)}</span>`
  switch (kindOf(href)) {
    case 'video': return `<video class="media-video" src="${src}" controls preload="metadata" playsinline></video>`
    case 'audio': return `<audio class="media-audio" src="${src}" controls preload="metadata"></audio>`
    case 'pdf': return `<iframe class="media-frame" src="${src}" aria-label="${label}"></iframe>`
    case 'page': return `<iframe class="media-frame" src="${src}" sandbox="allow-scripts allow-popups" aria-label="${label}"></iframe>`
    case 'file': return MEDIA_URL.test(href) ? `<a class="media-file" href="${src}" target="_blank">${escapeHtml(alt || 'Open the file')}</a>` : false
    default: return false
  }
}

// The kind of a file by its address. A document's video or audio has the Files tab's address of
// the file (MdDoc.tsx withImages: …/file?path=clips/a.m4a), with the name in its path parameter.
// A PDF or a page there stays an image: only a kept one (/api/media/…) shows in a frame (FRAME).
function kindOf(href: string): ReturnType<typeof mediaKind> {
  const own = mediaKind(href)
  if (own !== 'file') return own
  let path: string | null = null
  try { path = new URL(href, location.href).searchParams.get('path') } catch { /* not an address */ }
  const kind = path ? mediaKind(path) : own
  return kind === 'video' || kind === 'audio' ? kind : own
}

// Frames only from mediaHtml: a kept PDF or page, or a YouTube or Vimeo player.
const FRAME = /^(\/api\/media\/[0-9a-f]{24}\.(pdf|html?)|https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]+|https:\/\/player\.vimeo\.com\/video\/\d+)$/
DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  // Set for each frame: the list stays the same for later calls.
  if (data.tagName === 'iframe') data.allowedTags.iframe = FRAME.test((node as Element).getAttribute?.('src') ?? '')
})
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (node.tagName === 'IFRAME' && ['allow', 'allowfullscreen', 'sandbox'].includes(data.attrName)) data.forceKeepAttr = true
})

// An image pasted into a message has its size in its text (shared/images.ts): as attributes, they keep
// its place at the right width while it loads.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const size = node.tagName === 'IMG' && imageSize(node.getAttribute('alt') ?? '')
  if (!size) return
  node.setAttribute('width', String(size.w))
  node.setAttribute('height', String(size.h))
  node.setAttribute('alt', 'image')
})

// Web links open in a new tab, everywhere markdown is rendered (all of it goes through DOMPurify).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && /^https?:/i.test(node.getAttribute('href') ?? '')) {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

// Images and files the server keeps (/api/images/…, /api/media/…) come from the machine of the
// session that the text is in (sid; without it, the session on view): the chat beside an app or an artifact can show
// a session on another machine than the one on view.
export const served = (html: string, sid?: string) => html.replace(/(<(?:img|video|audio|iframe|a) [^>]*(?:src|href)=")(\/api\/(?:images|media)\/[^"]*)/g, (_, a: string, u: string) => a + media(u, sid ? machineOf(sid) : undefined))
  .replace(/<iframe [^>]*>/g, (t) => { const src = / src="([^"]*)"/.exec(t)?.[1]; return src?.startsWith('/m/') && !pageSandbox(src) ? t.replace(/ sandbox="[^"]*"/, '') : t })

// The sanitized HTML of a text, kept for each text: a component renders the same titles and
// labels again at each change of the page, and DOMPurify took most of that time. A text with a
// session link or an @ mention is not kept, because its HTML shows the session's title and critter.
// served() runs each time, because the address of a file depends on the session.
function cachedHtml(make: (md: string) => string): (md: string, sid?: string) => string {
  const kept = new Map<string, string>()
  return (md, sid) => {
    let html = kept.get(md)
    if (html == null) {
      html = make(md)
      // Nor one with an icon, until the icons came.
      if (!/session:|@[0-9a-f]{8}/.test(md) && (allIcons() || !md.includes(':lucide-'))) {
        if (kept.size >= 2000) kept.delete(kept.keys().next().value!)
        kept.set(md, html)
      }
    }
    return served(html, sid)
  }
}

export const renderMd = cachedHtml((md) => DOMPurify.sanitize(marked.parse(md, { async: false }) as string))

// What you write, and drafts you send back, is text, not HTML: a "<id>" in it
// shows as "<id>" instead of going missing as an unknown tag.
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const textMarked = new Marked(
  markedHighlight({ emptyLangClass: 'hljs', langPrefix: 'hljs language-', highlight: (code, lang) => linkUrls(highlight(code, lang)) }),
  {
    gfm: true, breaks: false, extensions: [highlightMark(), mention(), icon()],
    renderer: { html: ({ text }) => escapeHtml(text), codespan: urlCode, link(token) { return sessionLink(token.href, this.parser.parseInline(token.tokens)) } },
  },
)
export const renderText = cachedHtml((md) => DOMPurify.sanitize(textMarked.parse(md, { async: false }) as string))

export const renderInline = cachedHtml((md) => DOMPurify.sanitize(marked.parseInline(md, { async: false }) as string))

export const kTokens = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)

// How worn out a session is. Quality slips well before a 1M window is full,
// so tiredness is measured against at most 400k tokens.
export const fatigue = (used: number, window: number) => Math.min(1, used / Math.min(window || 200_000, 400_000))

export function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

// Pasted or dropped images: shrink big ones (the API rejects images over 5 MB
// and downsamples anything past ~1568px anyway), then upload.
const MAX_SIDE = 1568
export async function uploadImage(file: Blob, machine?: string): Promise<ImageRef> {
  let blob = file
  const bmp = await createImageBitmap(file).catch(() => null)
  if (bmp && (Math.max(bmp.width, bmp.height) > MAX_SIDE || file.size > 3_500_000)) {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
    const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale))
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    blob = await canvas.convertToBlob({ type: file.type === 'image/png' && file.size < 8_000_000 ? 'image/png' : 'image/jpeg', quality: 0.88 })
  }
  const dataUrl = await new Promise<string>((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(r.result as string)
    r.onerror = rej
    r.readAsDataURL(blob)
  })
  return api<ImageRef>('/api/images', 'POST', { dataUrl }, machine)
}

export function imagesFrom(dt: DataTransfer | null): File[] {
  return [...(dt?.files ?? [])].filter((f) => f.type.startsWith('image/'))
}

// iOS brings up the keyboard only for a focus inside a touch handler, and a comment card's
// field mounts after it. A hidden field takes the focus now; the card's field takes it over.
// Call it from the touch or click that opens the card. Only on a touch screen, and not while
// a card's field (or the hidden field) has the focus: taking it would empty a new card.
export function holdKeyboard() {
  if (!matchMedia('(pointer: coarse)').matches || document.activeElement?.closest('.note-card, [data-hold-keyboard]')) return
  const f = document.createElement('input')
  f.setAttribute('aria-hidden', 'true')
  f.setAttribute('data-hold-keyboard', '')
  f.tabIndex = -1
  f.style.cssText = 'position: fixed; top: 30%; left: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; font-size: 16px'
  document.body.appendChild(f)
  f.addEventListener('blur', () => f.remove(), { once: true })
  f.focus({ preventScroll: true })
  setTimeout(() => { if (document.activeElement === f) f.blur() }, 1000)
}

// The part of the page you see (above a phone's keyboard), in the coordinates that
// getBoundingClientRect gives, and where position: fixed puts top: 0 and left: 0 in them.
// With the keyboard open, iOS pans what you see, and the two do not agree: a fixed element
// at a box's top shows elsewhere. So place one at (x - fixed.left, y - fixed.top).
let probe: HTMLElement | null = null
export function visibleBox() {
  if (!probe) {
    probe = document.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'position: fixed; top: 0; left: 0; width: 0; height: 0; visibility: hidden; pointer-events: none'
    document.body.appendChild(probe)
  }
  const p = probe.getBoundingClientRect(), vv = visualViewport
  const top = p.top + (vv?.offsetTop ?? 0), left = p.left + (vv?.offsetLeft ?? 0)
  return { top, left, bottom: top + (vv?.height ?? innerHeight), right: left + (vv?.width ?? innerWidth), fixed: { top: p.top, left: p.left } }
}

// While you write a comment on a phone, the empty space after the messages (.transcript-over) is
// at least the keyboard's height (--kb), so a card on the last lines can come up above the
// keyboard, also when the keyboard takes more than half the screen. Set before the cards' own
// resize handler (Margin.tsx) scrolls a card into view.
if (typeof visualViewport !== 'undefined' && visualViewport && matchMedia('(pointer: coarse)').matches) {
  const vv = visualViewport
  const room = () => {
    const kb = document.activeElement?.closest('.note-card, [data-hold-keyboard]') && vv.scale < 1.05 ? Math.max(0, Math.round(innerHeight - vv.height)) : 0
    const v = kb > 80 ? `${kb}px` : ''
    if (document.documentElement.style.getPropertyValue('--kb') !== v) document.documentElement.style.setProperty('--kb', v)
  }
  vv.addEventListener('resize', room)
  addEventListener('focusin', room)
  addEventListener('focusout', () => setTimeout(room))
}
