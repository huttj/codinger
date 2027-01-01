// The preview card of a link in a message (shared/linkpreview.ts): the tooltip (tooltip.ts) shows
// it when the pointer is on the link. The server of the session's machine makes the content
// (server/linkpreview.ts). No card shows when it has no data. Settings choose what the cards show
// (or turn them off), and the hosts whose cards the page gets in advance.

import { isPreviewLink, onHosts, PREFETCH_HOSTS, type LinkPreview, type PreviewField, type PreviewMode, type PreviewMore, type Reply } from '../../shared/linkpreview.ts'
import { api, currentMachine, state, urlOf } from './store.ts'
import { timeAgo } from './util.ts'
import { mfetch } from './e2e.ts'

// The cards of links (and the rows of a card that load when it shows), for each machine and URL:
// the request, its reply when it came, and a second request when the reply is no longer current (again).
type Entry<T> = { p: Promise<Reply<T> | null>; r?: Reply<T> | null; again?: Promise<Reply<T> | null> }
const cache = new Map<string, Entry<unknown>>()
const current = (r: Reply<unknown>) => Date.now() < r.at + r.keep

const mode = (): PreviewMode => state.settings.linkPreviews ?? 'both'
// The host of a link, as the list of hosts with no images keeps it.
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } }
// The card of a link shows its image: the mode shows images, and the link's host is not in the list.
const showImage = (url: string) => mode() !== 'text' && !onHosts(url, state.settings.linkNoImages ?? [])

// The link at an element that has a preview card, if any: a web link in a message, not to this
// machine. A shared page has no server to ask.
export function previewLink(el: Element | null): HTMLAnchorElement | null {
  const a = el?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!a || state.share || mode() === 'off' || !isPreviewLink(a.href) || !a.closest('.md, .md-block, .transcript')) return null
  const u = new URL(a.href)
  return u.origin === location.origin || /^(localhost|127\.|\[::1\])/.test(u.hostname) ? null : a
}

function getReply<T>(url: string, machine: string, more: boolean): Promise<Reply<T> | null> {
  return mfetch(urlOf(`/api/link-preview?url=${encodeURIComponent(url)}${more ? '&more=1' : ''}`, machine))
    .then((r) => r.ok ? r.json() : null)
    .then((j) => j && 'preview' in j ? { preview: j.preview ?? null, at: j.at ?? Date.now(), keep: j.keep ?? 60_000 } : null)
    .catch(() => null)
}

// The card of a link. A card that is no longer current comes at once, with old: true; the server
// then makes it again, and newer gets the new one (null: it has none, or the request failed).
export function loadPreview(url: string, newer?: (p: LinkPreview | null) => void): Promise<{ preview: LinkPreview | null; old: boolean }> {
  return load<LinkPreview>(url, false, newer)
}
// The rows of a card that load only when it shows (LinkPreview.more), in the same way.
export function loadMore(url: string, newer?: (p: PreviewMore | null) => void): Promise<{ preview: PreviewMore | null; old: boolean }> {
  return load<PreviewMore>(url, true, newer)
}

function load<T>(url: string, more: boolean, newer?: (p: T | null) => void): Promise<{ preview: T | null; old: boolean }> {
  const machine = currentMachine()
  const key = `${machine}${more ? ' more' : ''} ${url}`
  const hit = cache.get(key) as Entry<T> | undefined
  if (hit?.r && !current(hit.r)) {
    hit.again ??= getReply<T>(url, machine, more).then((r) => {
      if (r) cache.set(key, { p: Promise.resolve(r), r })
      else hit.again = undefined
      return r
    })
    void hit.again.then((r) => newer?.(r?.preview ?? null))
    return Promise.resolve({ preview: hit.r.preview, old: true })
  }
  if (hit) return hit.p.then((r) => ({ preview: r?.preview ?? null, old: false }))
  const entry: Entry<T> = { p: getReply<T>(url, machine, more) }
  void entry.p.then((r) => { if (r) entry.r = r; else cache.delete(key) })
  cache.set(key, entry)
  return entry.p.then((r) => ({ preview: r?.preview ?? null, old: false }))
}

// The card with the rows that load when it shows: the rows that came, else a "Loading…" row for each
// label in more (rows: undefined). When none came (rows: null), the card has no such rows.
export function withMore(p: LinkPreview, rows: PreviewMore | null | undefined): LinkPreview {
  if (!p.more?.length) return p
  const add: PreviewField[] = rows === undefined ? p.more.map((label) => ({ label, lines: [{ text: 'Loading…', tone: 'muted' }] })) : rows?.fields ?? []
  return { ...p, fields: [...p.fields, ...add] }
}

// Lucide refresh-cw: it turns on the card while the server makes the card again.
const REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>'

// The end of a card that needs a sign-in: a button that runs the command in a Terminal window on the
// session's machine, as a <run> block does. Where Terminal cannot open, the command to run by hand.
function signInRow(command: string): HTMLElement {
  const row = document.createElement('div')
  row.className = 'lc-signin'
  const sid = state.selected
  if (!sid || (state.platform !== 'darwin' && state.platform !== 'win32')) {
    const code = document.createElement('code')
    code.textContent = command
    row.append('Run ', code)
    return row
  }
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'primary'
  b.textContent = 'Sign in'
  const note = document.createElement('span')
  note.textContent = `Runs ${command.split(' --')[0]} in Terminal`
  b.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    b.disabled = true
    api(`/api/sessions/${sid}/run`, 'POST', { command })
      .then(() => { note.textContent = 'Continue in Terminal' }, () => { b.disabled = false; note.textContent = 'Terminal did not open' })
  })
  row.append(b, note)
  return row
}

// The card, as the content of the tooltip, for the link at url, or null when it has nothing to
// show. changed: a part of the card went (an image that did not load, or an X that hid a part for
// the host); empty: nothing is left, and the card must close. old: the card is not current, and a
// new one comes: a refresh icon turns after the head.
export function previewCard(p: LinkPreview, url: string, changed: (empty: boolean) => void, old = false): HTMLElement | null {
  const el = (tag: string, cls: string, text?: string) => {
    const e = document.createElement(tag)
    e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  const m = mode()
  const host = hostOf(url)
  const card = el('div', 'link-card')
  // An X hides a part of the cards of this host from now on (Settings lists the hosts).
  const closer = (cls: string, label: string, setting: 'linkNoImages' | 'linkNoText', part: HTMLElement) => {
    const x = el('button', cls, '✕')
    x.setAttribute('type', 'button')
    x.setAttribute('aria-label', label)
    x.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const list = state.settings[setting] ?? []
      if (!list.includes(host)) void api('/api/settings', 'PUT', { [setting]: [...list, host] })
      drop(part)
    })
    return x
  }
  const drop = (part: HTMLElement) => {
    part.remove()
    card.classList.toggle('has-image', !!card.querySelector('.lc-image'))
    changed(!card.childElementCount)
  }
  const image = p.image && showImage(url)
  if (image) {
    const box = el('div', 'lc-image')
    const img = document.createElement('img')
    img.referrerPolicy = 'no-referrer'
    img.alt = ''
    img.src = p.image!
    img.onerror = () => drop(box)
    box.append(img, closer('lc-x lc-noimg', `No images from ${host}`, 'linkNoImages', box))
    card.append(box)
    card.classList.add('has-image')
  }
  if (m === 'text' || m === 'both' || !image) {
    if (onHosts(url, state.settings.linkNoText ?? [])) return image ? card : null
    const body = el('div', 'lc-body')
    const head = el('div', 'lc-head', p.head)
    if (old) { const r = el('span', 'lc-refresh'); r.innerHTML = REFRESH; r.setAttribute('aria-label', 'Getting the current data'); head.append(r) }
    const names = el('div', 'lc-names')
    names.append(head, el('div', 'lc-title', p.title))
    const who = el('div', 'lc-who')
    if (p.avatar && showImage(url)) {
      const img = document.createElement('img')
      img.className = 'lc-avatar'
      img.referrerPolicy = 'no-referrer'
      img.alt = ''
      img.onerror = () => img.remove()
      img.src = p.avatar
      who.append(img)
    }
    who.append(names)
    body.append(closer('lc-x lc-notext', `No text from ${host}`, 'linkNoText', body), who)
    card.append(body)
    if (m === 'image' && image) return card
    if (p.text) body.append(el('div', 'lc-text', p.text))
    const grid = el('div', 'lc-fields')
    for (const f of p.fields) {
      const when = f.date && Date.parse(f.date)
      const text = [when ? timeAgo(when) : '', f.text ?? ''].filter(Boolean).join(' ')
      const lines = f.lines?.length ? f.lines : text ? [{ text, tone: f.tone }] : []
      if (!lines.length) continue
      const value = el('span', 'lc-value')
      for (const l of lines) value.append(el('div', l.tone ?? '', l.text))
      grid.append(el('span', 'lc-label', f.label), value)
    }
    if (grid.childElementCount) body.append(grid)
    if (p.signIn) body.append(signInRow(p.signIn))
  }
  return card.childElementCount ? card : null
}

// Links on the hosts in Settings get their card (and its image) as soon as they show, so the card
// is there at once on hover. Other links wait for the hover: a plain fetch of some links does an
// action (a one-time sign-in link, an unsubscribe link).
const extraHosts = new Map<string, string[]>()   // machine → the hosts of its extras that are on (server/extras.ts)
const loadingHosts = new Set<string>()
// Settings calls it after a switch of an extra changes.
export function forgetExtraHosts() { extraHosts.clear() }

export function startPrefetch() {
  const seen = new WeakSet<Element>()
  let added: Element[] = [], queued = false
  const run = () => {
    queued = false
    const list = added
    added = []
    const machine = currentMachine()
    if (!extraHosts.has(machine) && !loadingHosts.has(machine)) {
      loadingHosts.add(machine)
      void mfetch(urlOf('/api/extras', machine)).then((r) => r.ok ? r.json() : null).catch(() => null)
        .then((j) => { extraHosts.set(machine, j?.prefetch ?? []); loadingHosts.delete(machine) })
    }
    const hosts = state.settings.linkPrefetch ?? [...PREFETCH_HOSTS, ...extraHosts.get(machine) ?? []]
    if (!hosts.length || mode() === 'off') return
    for (const root of list) {
      if (!root.isConnected) continue
      for (const a of [...(root.matches('a[href]') ? [root] : []), ...root.querySelectorAll('a[href]')]) {
        if (seen.has(a)) continue
        seen.add(a)
        const link = previewLink(a)
        if (!link || !onHosts(link.href, hosts)) continue
        void loadPreview(link.href).then(({ preview: p }) => {
          if (!p?.image || !showImage(link.href)) return
          const img = new Image()
          img.referrerPolicy = 'no-referrer'
          img.src = p.image
        })
      }
    }
  }
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof Element) added.push(n)
    if (added.length && !queued) { queued = true; (window.requestIdleCallback ?? setTimeout)(run) }
  }).observe(document.body, { childList: true, subtree: true })
}
