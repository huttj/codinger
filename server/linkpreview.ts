// The content of the preview card for a link (shared/linkpreview.ts). The handlers of the extras
// that are on (server/extras.ts) go first; any other web link gets the card of its page. A handler
// that cannot get the data (no access, a network error, a sign-in page) gives null, and the link
// shows no card. A handler that needs a sign-in can give a card that asks for it (signIn). Results stay in a cache for the time the card says (keep), else a day for
// a web page (also on disk) and a minute for a card from an extra.

import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { isPreviewLink, type LinkPreview, type PreviewMore, type PreviewReply, type Reply } from '../shared/linkpreview.ts'
import { extraXPost, linkHandlers } from './extras.ts'
import { DATA } from './store.ts'

const MIN = 60_000
const KEEP = { page: 24 * 60 * MIN, extra: MIN }
const KEEP_NONE = { page: 10 * MIN, extra: 20_000 }   // a miss (no card)
const DISK = path.join(DATA, 'link-previews')   // the cards of web pages: one file for each URL
const cache = new Map<string, Promise<Reply<LinkPreview | PreviewMore>>>()
let swept = false

// The card of a link; with more, the rows of the card that load only when it shows (LinkHandler.more).
export async function linkPreview(url: string, more = false): Promise<Reply<LinkPreview | PreviewMore> | null> {
  if (!isPreviewLink(url)) return null
  const now = Date.now()
  if (cache.size > 2000) cache.clear()
  let resolve: () => Promise<LinkPreview | PreviewMore | null>, key: string, kind: 'page' | 'extra'
  const h = (await linkHandlers()).find((x) => x.match.test(url))
  if (more) {
    if (!h?.more) return null
    const m = h.match.exec(url)!
    kind = 'extra'
    key = `${h.key} more ${m.slice(1).join(' ')}`
    resolve = () => h.more!(m, url)
  } else if (h) {
    const m = h.match.exec(url)!
    kind = 'extra'
    key = `${h.key} ${m.slice(1).join(' ')}`
    resolve = () => h.resolve(m, url)
  } else {
    kind = 'page'
    const post = xPost(url)
    key = post ? `x post2 ${post}` : `page2 ${url.split('#')[0]}`   // page2: the cards saved as "page" could hold a notice about JavaScript; post2: those saved as "post" have no avatar
    resolve = () => post ? xCard(post) : webPage(url)
  }
  const hit = cache.get(key)
  if (hit) {
    const r = await hit
    if (r.at + r.keep > now) return r
    cache.delete(key)
  }
  const file = kind === 'page' ? path.join(DISK, `${crypto.createHash('sha1').update(key).digest('hex')}.json`) : null
  if (file && !swept) { swept = true; sweep() }
  const saved = file ? readSaved(file) : null
  if (saved) { cache.set(key, Promise.resolve(saved)); return saved }
  const p = resolve().catch(() => null).then((preview): Reply<LinkPreview | PreviewMore> => {
    const at = Date.now()
    const keep = preview ? preview.keep ?? KEEP[kind] : KEEP_NONE[kind]
    return { preview, at, keep }
  })
  cache.set(key, p)
  void p.then((r) => {
    if (file) try { fs.mkdirSync(DISK, { recursive: true }); fs.writeFileSync(file, JSON.stringify(r)) } catch { /* no cache on disk */ }
  })
  return p
}

function readSaved(file: string): PreviewReply | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    // A file from before keep: until, the time it ended.
    const r: PreviewReply = j.until ? { preview: j.preview, at: j.until - (j.preview ? KEEP.page : KEEP_NONE.page), keep: j.preview ? KEEP.page : KEEP_NONE.page } : j
    return r.at + r.keep > Date.now() ? r : null
  } catch { return null }
}
// Once in each run of the server: the files of cards that ended go.
function sweep() {
  try { for (const f of fs.readdirSync(DISK)) if (!readSaved(path.join(DISK, f))) fs.rmSync(path.join(DISK, f), { force: true }) } catch { /* no folder yet */ }
}

// --- Any web page -----------------------------------------------------------------------------

// The fetch says who it is only in general terms, and sends no cookies.
const UA = 'Mozilla/5.0 (compatible; link-preview/1.0)'
const MAX_BYTES = 512 * 1024

// Only hosts on the internet: not this machine, and not the local network.
function privateIp(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
    if (v4) return privateIp(v4)
    return /^(::1?$|f[cd]|fe[89ab])/i.test(ip)
  }
  const [a, b] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128) || a >= 224
}
async function publicHost(host: string): Promise<boolean> {
  if (/^(localhost|.*\.(local|localhost|internal|lan|home))$/i.test(host)) return false
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) return !privateIp(host.replace(/^\[|\]$/g, ''))
  const all = await dns.lookup(host, { all: true }).catch(() => [])
  return all.length > 0 && all.every((x) => !privateIp(x.address))
}

// The HTML of a page and the URL it came from after redirects, or null. Each redirect is checked again.
async function getPage(url: string): Promise<{ url: string; html: string } | null> {
  let at = url
  for (let i = 0; i < 6; i++) {
    const u = new URL(at)
    if (!/^https?:$/.test(u.protocol) || !await publicHost(u.hostname)) return null
    const r = await fetch(at, { redirect: 'manual', headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en' }, signal: AbortSignal.timeout(8000) })
    const to = r.headers.get('location')
    if (r.status >= 300 && r.status < 400 && to) { await r.body?.cancel(); at = new URL(to, at).href; continue }
    const type = r.headers.get('content-type') ?? ''
    if (!r.ok || !/html/i.test(type) || !r.body) { await r.body?.cancel(); return null }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(c)
      size += c.length
      if (size >= MAX_BYTES) break
    }
    const charset = /charset=([\w-]+)/i.exec(type)?.[1] ?? 'utf-8'
    let html: string
    try { html = new TextDecoder(charset).decode(Buffer.concat(chunks)) } catch { html = Buffer.concat(chunks).toString('utf8') }
    return { url: at, html }
  }
  return null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·' }
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all }
  return ENTITIES[e.toLowerCase()] ?? all
})
// Text without tags: a block tag is a space, an inline tag (a link, a bold word) is nothing.
const plain = (html: string) => decode(html.replace(/<\/?(p|div|br|li|ul|ol|tr|td|th|h\d|section|blockquote)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
const cut = (s: string, n: number) => s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`
const attrs = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map((a) => [a[1].toLowerCase(), a[2] ?? a[3] ?? a[4]]))

// The notice of a page that needs scripts: it says nothing about the link.
const NO_SCRIPT = /\b(enable|turn on|activate|requires?|needs?) (your )?java ?script\b|\bjava ?script (is|has been) (disabled|not (available|enabled)|turned off|required)\b/i

// The first paragraph of the main text with some length, for a page with no description.
function firstParagraph(html: string): string {
  const body = html.replace(/<(script|style|noscript|svg|nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    // Tags without their attributes: an attribute's value can hold tags (Wikipedia's data-mw).
    .replace(/<([a-z][\w-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi, '<$1>')
  const main = /<(main|article)\b[\s\S]*?<\/\1>/i.exec(body)?.[0] ?? body
  for (const p of main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = plain(p[1])
    if (NO_SCRIPT.test(t)) return ''   // the rest of such a page is its footer
    if (t.length >= 60) return t
  }
  return ''
}

// Not \b: an underscore is a word character, and Azure DevOps sends a sign-in to /_signin.
const SIGN_IN = /(?<![a-z])(log-?in|sign-?in|sign_in|oauth2?|authorize|sso|saml|auth)(?![a-z])/i

async function webPage(url: string): Promise<LinkPreview | null> {
  const page = await getPage(url)
  if (!page) return null
  // A page that sends you to sign in has nothing to show about the link.
  if (SIGN_IN.test(new URL(page.url).pathname) && !SIGN_IN.test(new URL(url).pathname)) return null
  const html = page.html.slice(0, MAX_BYTES)
  const meta = new Map<string, string>()
  for (const t of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(t[0])
    const k = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase()
    if (k && a.content != null && !meta.has(k)) meta.set(k, decode(a.content).replace(/\s+/g, ' ').trim())
  }
  const title = meta.get('og:title') || meta.get('twitter:title') || plain(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const text = meta.get('og:description') || meta.get('description') || meta.get('twitter:description') || firstParagraph(html)
  if (!title && !text) return null
  // Only the name of the site, which the link shows already ("X" for x.com).
  if (!text && title.toLowerCase() === new URL(page.url).hostname.replace(/^www\./, '').split('.')[0]) return null
  // A sign-in page on another host that a path does not show (a login server with its own paths).
  if (new URL(page.url).hostname !== new URL(url).hostname && /\b(sign|log) ?in\b/i.test(title)) return null
  let image: string | undefined
  try {
    const src = meta.get('og:image') || meta.get('og:image:url') || meta.get('og:image:secure_url') || meta.get('twitter:image') || meta.get('twitter:image:src')
    const abs = src ? new URL(src, page.url) : null
    if (abs?.protocol === 'https:') image = abs.href
  } catch { /* no image */ }
  const host = new URL(page.url).hostname.replace(/^www\./, '')
  const site = meta.get('og:site_name')
  return { head: site && site.toLowerCase() !== host ? `${cut(site, 60)} · ${host}` : host, title: cut(title || host, 200), text: text ? cut(text, 320) : undefined, image, fields: [] }
}

// --- A post on X ------------------------------------------------------------------------------

// A page of X has no content without scripts, so the card of a post comes from X's public oEmbed
// service, which gives the author, the text and the date. It has no picture of the author: that comes
// from an extra that is on (Extra.xPost), if any.
const xPost = (url: string) => /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:i\/web|\w+)\/status(?:es)?\/(\d{1,25})(?![^/?#])/i.exec(url)?.[1]

// The author's picture, or undefined when no extra gives it in 4 seconds: the card does not wait longer.
async function xAvatar(id: string): Promise<string | undefined> {
  const late = new Promise<null>((r) => setTimeout(r, 4000, null).unref())
  const post = await Promise.race([extraXPost(id).catch(() => null), late]) as { user?: { profile_image_url_https?: unknown } } | null
  const src = post?.user?.profile_image_url_https
  // _normal is 48px wide, _bigger 73px: enough for 32px on a sharp screen.
  return typeof src === 'string' && src.startsWith('https://pbs.twimg.com/') ? src.replace(/_normal(\.\w+)$/, '_bigger$1') : undefined
}

async function xCard(id: string): Promise<LinkPreview | null> {
  const picture = xAvatar(id)
  const r = await fetch(`https://publish.x.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(`https://x.com/i/status/${id}`)}`, {
    headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'en' }, signal: AbortSignal.timeout(8000),
  })
  if (!r.ok) { await r.body?.cancel(); return null }
  const j = await r.json() as { author_name?: string; author_url?: string; html?: string }
  const html = j.html ?? ''
  // The links to the post's own pictures or video at the end say nothing in a card.
  const text = plain(/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? '').replace(/(\s*pic\.(twitter|x)\.com\/\w+)+$/i, '')
  const handle = /\/(\w+)\/?$/.exec(j.author_url ?? '')?.[1]
  if (!j.author_name && !handle) return null
  const date = plain(/<a\b[^>]*>([^<]*)<\/a>\s*<\/blockquote>/i.exec(html)?.[1] ?? '')
  const avatar = await picture
  // A card with no avatar stays for less time, so that it gets one soon after the extra is on.
  return { avatar, keep: avatar ? undefined : 10 * MIN, head: ['X', date].filter(Boolean).join(' · '), title: cut([j.author_name, handle && `@${handle}`].filter(Boolean).join(' '), 200), text: text ? cut(text, 320) : undefined, fields: [] }
}
