// The preview card of a link in a message (shared/linkpreview.ts): the tooltip (tooltip.ts) shows
// it when the pointer is on the link. The server of the session's machine makes the content
// (server/linkpreview.ts). No card shows when it has no data. Settings choose what the cards show
// (or turn them off), and the hosts whose cards the page gets in advance.

import { linkKind, onHosts, PREFETCH_HOSTS, type LinkPreview, type PreviewMode } from '../../shared/linkpreview.ts'
import { currentMachine, state, urlOf } from './store.ts'
import { timeAgo } from './util.ts'

const KEEP_MS = 60_000
const cache = new Map<string, { at: number; p: Promise<LinkPreview | null> }>()

const mode = (): PreviewMode => state.settings.linkPreviews ?? 'both'

// The link at an element that has a preview card, if any: a web link in a message, not to this
// machine. A shared page has no server to ask.
export function previewLink(el: Element | null): HTMLAnchorElement | null {
  const a = el?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!a || state.share || mode() === 'off' || !linkKind(a.href) || !a.closest('.md, .md-block, .transcript')) return null
  const u = new URL(a.href)
  return u.origin === location.origin || /^(localhost|127\.|\[::1\])/.test(u.hostname) ? null : a
}

export function loadPreview(url: string): Promise<LinkPreview | null> {
  const machine = currentMachine()
  const key = `${machine} ${url}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.p
  const p = fetch(urlOf(`/api/link-preview?url=${encodeURIComponent(url)}`, machine))
    .then((r) => r.ok ? r.json() : null).then((j) => j?.preview ?? null).catch(() => null)
  cache.set(key, { at: Date.now(), p })
  return p
}

// The card, as the content of the tooltip. onImage: the image did not load, and the card changed size.
export function previewCard(p: LinkPreview, onImage: () => void): HTMLElement {
  const el = (tag: string, cls: string, text?: string) => {
    const e = document.createElement(tag)
    e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  const m = mode()
  const card = el('div', 'link-card')
  if (p.image && m !== 'text') {
    const img = document.createElement('img')
    img.className = 'lc-image'
    img.referrerPolicy = 'no-referrer'
    img.alt = ''
    img.src = p.image
    img.onerror = () => { img.remove(); card.classList.remove('has-image'); onImage() }
    card.append(img)
    card.classList.add('has-image')
  }
  card.append(el('div', 'lc-head', p.head), el('div', 'lc-title', p.title))
  if (m === 'image' && p.image) return card
  if (p.text) card.append(el('div', 'lc-text', p.text))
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
  if (grid.childElementCount) card.append(grid)
  return card
}

// Links on the hosts in Settings get their card (and its image) as soon as they show, so the card
// is there at once on hover. Other links wait for the hover: a plain fetch of some links does an
// action (a one-time sign-in link, an unsubscribe link).
export function startPrefetch() {
  const seen = new WeakSet<Element>()
  let added: Element[] = [], queued = false
  const run = () => {
    queued = false
    const list = added
    added = []
    const hosts = state.settings.linkPrefetch ?? PREFETCH_HOSTS
    if (!hosts.length || mode() === 'off') return
    for (const root of list) {
      if (!root.isConnected) continue
      for (const a of [...(root.matches('a[href]') ? [root] : []), ...root.querySelectorAll('a[href]')]) {
        if (seen.has(a)) continue
        seen.add(a)
        const link = previewLink(a)
        if (!link || !onHosts(link.href, hosts)) continue
        void loadPreview(link.href).then((p) => {
          if (!p?.image || mode() === 'text') return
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
