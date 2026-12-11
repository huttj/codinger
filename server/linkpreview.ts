// The content of the preview card for a link (shared/linkpreview.ts): one resolver for each kind
// of link. A resolver that cannot get the data (no sign-in, no access, a network error, a sign-in
// page) gives null, and the link shows no card. Results stay in a cache: web pages on disk for a
// day, Azure DevOps data in memory for a minute.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { LINK_KINDS, linkKind, type LinkKind, type LinkPreview, type PreviewField, type Tone } from '../shared/linkpreview.ts'
import { DATA } from './store.ts'

// How long a card stays, and a miss (no card): ADO data changes often; a web page seldom.
const KEEP: Record<LinkKind, number> = { 'ado-workitem': 60_000, 'ado-pr': 60_000, 'ado-build': 60_000, page: 24 * 3600_000 }
const KEEP_NONE: Record<LinkKind, number> = { 'ado-workitem': 20_000, 'ado-pr': 20_000, 'ado-build': 20_000, page: 10 * 60_000 }
const DISK = path.join(DATA, 'link-previews')   // the cards of web pages: one file for each URL
type Entry = { until: number; p: Promise<LinkPreview | null> }
const cache = new Map<string, Entry>()
let swept = false

export function linkPreview(url: string): Promise<LinkPreview | null> {
  const kind = linkKind(url)
  if (!kind) return Promise.resolve(null)
  const m = LINK_KINDS[kind].exec(url)!
  const key = kind === 'page' ? `page ${url.split('#')[0]}` : `${kind} ${m.slice(1).join(' ')}`
  const now = Date.now()
  for (const [k, v] of cache) if (v.until < now) cache.delete(k)
  const hit = cache.get(key)
  if (hit) return hit.p
  const file = kind === 'page' ? path.join(DISK, `${crypto.createHash('sha1').update(key).digest('hex')}.json`) : null
  if (file && !swept) { swept = true; sweep() }
  const saved = file ? readSaved(file) : null
  if (saved) {
    cache.set(key, { until: saved.until, p: Promise.resolve(saved.preview) })
    return Promise.resolve(saved.preview)
  }
  const entry: Entry = { until: now + KEEP[kind], p: RESOLVERS[kind](m, url).catch(() => null) }
  cache.set(key, entry)
  void entry.p.then((preview) => {
    if (!preview) entry.until = Date.now() + KEEP_NONE[kind]
    if (file) try { fs.mkdirSync(DISK, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ until: entry.until, preview })) } catch { /* no cache on disk */ }
  })
  return entry.p
}

function readSaved(file: string): { until: number; preview: LinkPreview | null } | null {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j.until > Date.now() ? j : null } catch { return null }
}
// Once in each run of the server: the files of cards that ended go.
function sweep() {
  try { for (const f of fs.readdirSync(DISK)) if (!readSaved(path.join(DISK, f))) fs.rmSync(path.join(DISK, f), { force: true }) } catch { /* no folder yet */ }
}

// --- Azure DevOps ------------------------------------------------------------------------------

// A token from the Azure CLI's sign-in (az login), for the Azure DevOps API. It stays until it
// ends; when az has no sign-in, the server asks again after a minute.
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'
let token: { value: string | null; until: number } | null = null
let asking: Promise<string | null> | null = null

function adoToken(): Promise<string | null> {
  if (token && Date.now() < token.until) return Promise.resolve(token.value)
  asking ??= new Promise<string | null>((resolve) => {
    // A server that a GUI started can have a short PATH.
    const PATH = [process.env.PATH ?? '', '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter)
    execFile('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '-o', 'json'],
      { env: { ...process.env, PATH }, timeout: 20_000, windowsHide: true, shell: process.platform === 'win32' },
      (err, out) => {
        let value: string | null = null, until = Date.now() + 60_000
        try {
          if (!err) {
            const j = JSON.parse(String(out))
            value = j.accessToken ?? null
            const ends = j.expires_on ? j.expires_on * 1000 : Date.parse(j.expiresOn)
            if (value && ends) until = ends - 5 * 60_000
          }
        } catch { value = null }
        token = { value, until }
        asking = null
        resolve(value)
      })
  })
  return asking
}

async function ado(base: string, api: string): Promise<any> {
  const t = await adoToken()
  if (!t) return null
  const r = await fetch(`${base}/_apis/${api}`, { headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  // An expired or refused token: ask az again next time.
  if (r.status === 401 || r.status === 203) token = null
  if (!r.ok || !r.headers.get('content-type')?.includes('json')) return null
  return r.json()
}

// The base URL of the project, from the parts of the link: org (dev.azure.com or visualstudio.com) and project.
const adoBase = (m: RegExpExecArray) => `https://dev.azure.com/${m[1] ?? m[2]}/${m[3]}`
const person = (p: any): string => p?.displayName ?? p?.uniqueName ?? ''

async function adoWorkItem(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const id = m[4]
  const fields = ['System.WorkItemType', 'System.Title', 'System.State', 'System.AssignedTo', 'System.ChangedDate', 'System.ChangedBy']
  const w = await ado(adoBase(m), `wit/workitems/${id}?fields=${fields.join(',')}&api-version=7.1`)
  const f = w?.fields
  if (!f) return null
  return {
    head: `${f['System.WorkItemType'] ?? 'Work item'} ${id}`,
    title: f['System.Title'] ?? '',
    fields: [
      { label: 'State', text: f['System.State'] },
      { label: 'Assigned to', text: person(f['System.AssignedTo']) || 'Nobody' },
      { label: 'Changed', date: f['System.ChangedDate'], text: person(f['System.ChangedBy']) ? `by ${person(f['System.ChangedBy'])}` : undefined },
    ],
  }
}

const VOTES: Record<string, string> = { '10': 'approved', '5': 'approved with suggestions', '-5': 'waiting for author', '-10': 'rejected' }

async function adoPullRequest(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const base = adoBase(m), id = m[5]
  const pr = await ado(base, `git/pullrequests/${id}?api-version=7.1`)
  if (!pr?.pullRequestId) return null
  const status = pr.isDraft && pr.status === 'active' ? 'Draft' : String(pr.status ?? '').replace(/^./, (c) => c.toUpperCase())
  const out: PreviewField[] = [
    { label: 'Status', text: status, tone: pr.status === 'completed' ? 'ok' : pr.status === 'abandoned' ? 'bad' : undefined },
    { label: 'Author', text: person(pr.createdBy) },
    { label: 'Target', text: String(pr.targetRefName ?? '').replace(/^refs\/heads\//, '') },
  ]
  // Reviewers: each vote on its own line; the ones with no vote as a count. Groups show only with a vote.
  const rs: any[] = pr.reviewers ?? []
  const voted = rs.filter((r) => r.vote && VOTES[r.vote]).sort((a, b) => b.vote - a.vote)
  const none = rs.filter((r) => !r.vote && !r.isContainer).length
  const lines = [...voted.map((r) => `${person(r)}: ${VOTES[r.vote]}`), ...(none ? [`${none} with no vote`] : [])]
  out.push({ label: 'Reviewers', text: lines.join('\n') || 'None', tone: voted.some((r) => r.vote < 0) ? 'bad' : undefined })
  // Checks: the branch policies of the PR (builds, statuses, required reviewers).
  const project = pr.repository?.project?.id
  const ev = project ? await ado(base, `policy/evaluations?artifactId=${encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${project}/${id}`)}&api-version=7.1-preview.1`) : null
  // A closed PR waits for nothing: a check that still waits there does not show.
  const waits = (e: any) => e.status === 'running' || e.status === 'queued'
  const checks: any[] = (ev?.value ?? []).filter((e: any) => e.status && e.status !== 'notApplicable' && (pr.status === 'active' || !waits(e)))
  if (checks.length) {
    const name = (e: any) => e.configuration?.settings?.displayName ?? e.configuration?.type?.displayName ?? 'Check'
    const failed = checks.filter((e) => e.status === 'rejected' || e.status === 'broken')
    const running = checks.filter(waits)
    const passed = checks.length - failed.length - running.length
    const lines = [
      ...(failed.length ? [{ text: `${failed.length} failed: ${failed.map(name).join(', ')}`, tone: 'bad' as const }] : []),
      ...(running.length ? [{ text: `${running.length} waiting: ${running.map(name).join(', ')}`, tone: 'warn' as const }] : []),
      ...(passed ? [{ text: `${passed} passed`, tone: 'ok' as const }] : []),
    ]
    out.push({ label: 'Checks', lines })
  }
  if (pr.closedDate && pr.status !== 'active') out.push({ label: status, date: pr.closedDate })
  else if (pr.creationDate) out.push({ label: 'Opened', date: pr.creationDate })
  return { head: `Pull request ${id} · ${pr.repository?.name ?? decodeURIComponent(m[4])}`, title: pr.title ?? '', fields: out }
}

const RESULTS: Record<string, [string, Tone]> = {
  succeeded: ['Succeeded', 'ok'], partiallySucceeded: ['Partly succeeded', 'warn'], failed: ['Failed', 'bad'], canceled: ['Canceled', 'warn'],
}

// A pipeline run: its result, branch, the commit or PR that started it, and its stages.
async function adoBuild(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const base = adoBase(m), id = m[4]
  const [b, tl] = await Promise.all([ado(base, `build/builds/${id}?api-version=7.1`), ado(base, `build/builds/${id}/timeline?api-version=7.1`)])
  if (!b?.id) return null
  const t = b.triggerInfo ?? {}
  const done = b.status === 'completed'
  const [status, tone] = done ? RESULTS[b.result] ?? [String(b.result ?? 'Completed'), undefined]
    : b.status === 'inProgress' ? ['Running', 'warn' as Tone] : b.status === 'notStarted' ? ['Queued', undefined] : [String(b.status ?? ''), undefined]
  const branch = String(b.sourceBranch ?? '').replace(/^refs\/heads\//, '').replace(/^refs\/pull\/(\d+)\/merge$/, 'PR $1')
  const out: PreviewField[] = [
    { label: 'Status', text: status, tone },
    { label: 'Branch', text: branch },
    { label: 'Requested for', text: person(b.requestedFor) },
  ]
  // Stages in their order: the ones that failed, run or wait by name; the others as counts.
  const stages: any[] = (tl?.records ?? []).filter((r: any) => r.type === 'Stage').sort((x: any, y: any) => (x.order ?? 0) - (y.order ?? 0))
  if (stages.length) {
    const by = (f: (r: any) => boolean) => stages.filter(f).map((r) => r.name)
    const failed = by((r) => r.result === 'failed' || r.result === 'canceled')
    const running = by((r) => r.state === 'inProgress')
    const waiting = by((r) => r.state === 'pending' && !done)
    const passed = by((r) => r.result === 'succeeded' || r.result === 'succeededWithIssues').length
    const skipped = by((r) => r.result === 'skipped').length
    const lines = [
      ...(failed.length ? [{ text: `${failed.length} failed: ${failed.join(', ')}`, tone: 'bad' as const }] : []),
      ...(running.length ? [{ text: `${running.length} running: ${running.join(', ')}`, tone: 'warn' as const }] : []),
      ...(waiting.length ? [{ text: `${waiting.length} waiting: ${waiting.join(', ')}` }] : []),
      ...(passed ? [{ text: `${passed} passed`, tone: 'ok' as const }] : []),
      ...(skipped ? [{ text: `${skipped} skipped` }] : []),
    ]
    out.push({ label: 'Stages', lines })
  }
  if (b.finishTime) out.push({ label: 'Finished', date: b.finishTime })
  else if (b.startTime) out.push({ label: 'Started', date: b.startTime })
  else if (b.queueTime) out.push({ label: 'Queued', date: b.queueTime })
  const title = t['ci.message'] ?? (t['pr.number'] ? `Pull request ${t['pr.number']}` : '')
  return { head: `Run ${b.buildNumber ?? id} · ${b.definition?.name ?? 'Pipeline'}`, title: cut(String(title).split('\n')[0], 200) || (b.definition?.name ?? `Run ${id}`), fields: out }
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

// The first paragraph of the main text with some length, for a page with no description.
function firstParagraph(html: string): string {
  const body = html.replace(/<(script|style|noscript|svg|nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ')
  const main = /<(main|article)\b[\s\S]*?<\/\1>/i.exec(body)?.[0] ?? body
  for (const p of main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = plain(p[1])
    if (t.length >= 60) return t
  }
  return ''
}

// Not \b: an underscore is a word character, and Azure DevOps sends a sign-in to /_signin.
const SIGN_IN = /(?<![a-z])(log-?in|sign-?in|sign_in|oauth2?|authorize|sso|saml|auth)(?![a-z])/i

async function webPage(_m: RegExpExecArray, url: string): Promise<LinkPreview | null> {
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

const RESOLVERS: Record<LinkKind, (m: RegExpExecArray, url: string) => Promise<LinkPreview | null>> = {
  'ado-workitem': adoWorkItem,
  'ado-pr': adoPullRequest,
  'ado-build': adoBuild,
  page: webPage,
}
