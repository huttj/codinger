// The page's address says what shows: the session (s), the Artifacts page (page) with the
// artifact (a) and version (v) on it, Settings and its page (settings), and the artifact in the
// session's preview pane (a, v) and whether it takes the full width (wide). A change to one of
// these makes a history entry, so the browser's back and forward buttons go between them, and
// a reload or a copied link comes back to the same place.
// The side panel's tab and place (pane, swap, pleft) and the sidebar (side, rows, tab) are in it too, but a change to them
// changes the address in place, with no entry, and back and forward leave them as they are.
// So does any change the server makes (a session that is gone, an artifact an agent shows),
// and on a phone every change does: there the back swipe opens the sessions (main.tsx).

import type { SessionMeta } from '../../shared/types.ts'
import { changed, onChanged, opened, panelOf, quiet, select, setPanel, sideHidden, state, wsOf } from './store.ts'

// A link can open the New session dialog with its fields filled in, for another app to hand work
// over (Prolifica's Ask): ?new&cwd=…&title=…&prompt=…. It never starts a session by itself, since
// any page could link here: you look at it and press Create. The address drops these at once.
export type LinkedNew = { cwd: string; title: string; prompt: string }
export let linkedNew: LinkedNew | null = null
export function closeLinkedNew() { linkedNew = null; changed() }
const NEW_KEYS = ['new', 'cwd', 'title', 'prompt']

const phone = matchMedia('(max-width: 720px)')
const num = (x: string | null) => x != null && /^\d+$/.test(x) ? Number(x) : undefined

// What shows, as the address's two parts: where you are (nav), and how the panes are (look).
function encode(): { nav: URLSearchParams; look: URLSearchParams } {
  const nav = new URLSearchParams(), look = new URLSearchParams()
  if (state.selected) nav.set('s', state.selected)
  if (state.page === 'artifacts') {
    nav.set('page', 'artifacts')
    if (state.artifact) nav.set('a', state.artifact)
    if (state.artifactV != null) nav.set('v', String(state.artifactV))
  } else {
    const t = state.preview[state.selected]?.target
    if (panelOf(state.selected).tab === 'preview' && t && 'artifact' in t) {
      nav.set('a', t.artifact)
      if (t.v != null) nav.set('v', String(t.v))
    }
  }
  const panel = panelOf(state.selected)
  if (panel.wide) nav.set('wide', '1')
  if (state.settingsPage) nav.set('settings', state.settingsPage)
  look.set('pane', panel.tab ?? 'off')
  if (panel.swap) look.set('swap', '1')
  if (panel.left != null) look.set('pleft', panel.left ? '1' : '0')
  if (sideHidden()) look.set('side', 'hidden')
  if (state.sideAll) look.set('rows', 'all')
  return { nav, look }
}

// Show what an address says. look: the panes and the sidebar too (on a load, not on back or forward).
function apply(q: URLSearchParams, look: boolean) {
  // On back or forward, an address with no session is the blank view.
  const s = q.get('s') ?? (look ? state.selected : '')
  state.selected = s
  state.page = q.get('page') === 'artifacts' ? 'artifacts' : null
  const a = q.get('a'), v = num(q.get('v'))
  if (state.page) { state.artifact = a; state.artifactV = v }
  else if (a && s) {
    const t = state.preview[s]?.target
    if (!t || !('artifact' in t) || t.artifact !== a || t.v !== v) state.preview = { ...state.preview, [s]: { target: { artifact: a, v }, at: 0 } }
  }
  if (s && panelOf(s).wide !== (q.get('wide') === '1')) setPanel(s, { wide: q.get('wide') === '1' })
  state.settingsPage = q.get('settings')
  if (!look) return
  // A session opened in a new tab (sessionUrl) shows in its own workspace.
  const ws = q.get('ws')
  if (ws) state.workspace = ws
  const pane = q.get('pane')
  if (!phone.matches && pane && s) setPanel(s, { tab: pane === 'off' ? null : (['board', 'preview', 'files', 'items'] as const).find((t) => t === pane) ?? panelOf(s).tab, swap: q.get('swap') === '1', left: q.get('pleft') == null ? undefined : q.get('pleft') === '1' })
  state.sideHiddenIn = { ...state.sideHiddenIn, [state.workspace]: q.get('side') === 'hidden' }
  state.sideAll = q.get('rows') === 'all'
}

let lastNav = ''
function sync() {
  const { nav, look } = encode()
  const key = nav.toString()
  const all = [key, look.toString()].filter(Boolean).join('&')
  const url = `${location.pathname}${all ? `?${all}` : ''}${location.hash}`
  const push = key !== lastNav && !quiet && !phone.matches && state.loaded
  lastNav = key
  if (url === `${location.pathname}${location.search}${location.hash}`) return
  if (push) history.pushState(null, '', url)
  else history.replaceState(history.state, '', url)
}

// A session in a new tab: Cmd+click (Ctrl+click off a Mac) or a middle click on a session, or
// Cmd+Enter or Shift+Enter in the palette. ws goes once, on the load (apply), and the address drops it.
// meta: the session, when the caller has it (a list of rows), so each row does not look it up.
export function sessionUrl(id: string, meta?: SessionMeta): string {
  const s = meta ?? state.sessions.find((x) => x.id === id)
  const q = new URLSearchParams({ s: id })
  if (s?.kind === 'worker') q.set('ws', wsOf(s))
  return `${location.pathname}?${q}`
}
export const newTab = (e: { metaKey: boolean; ctrlKey: boolean; button?: number }) => e.metaKey || e.ctrlKey || e.button === 1
// Show a session here, or with newTab(e), in a new tab.
export function openSession(id: string, e?: { metaKey: boolean; ctrlKey: boolean; button?: number }) {
  if (e && newTab(e)) window.open(sessionUrl(id), '_blank', 'noopener')
  else select(id)
}

// ?window=artifact&a=<name>&v=<n>: a page with only that artifact and its chat (Artifacts.tsx:
// ArtifactWindow), which "Open in a new tab" opens. Its address stays as it is.
// ?window=app&a=<id>: a page with only a local app (Artifacts.tsx, AppWindow).
export const appWindow: string | null = (() => { const q = new URLSearchParams(location.search); return q.get('window') === 'app' ? q.get('a') : null })()
export const artifactWindow: { name: string; v?: number } | null = (() => {
  const q = new URLSearchParams(location.search)
  return q.get('window') === 'artifact' && q.get('a') ? { name: q.get('a')!, v: num(q.get('v')) } : null
})()

export function initUrl() {
  if (artifactWindow || appWindow) return
  const q = new URLSearchParams(location.search)
  if (q.has('new') || q.has('prompt')) linkedNew = { cwd: q.get('cwd') ?? '', title: q.get('title') ?? '', prompt: q.get('prompt') ?? '' }
  for (const k of NEW_KEYS) q.delete(k)
  // A bare address keeps what you had open last time (saved in the browser).
  if (q.size) apply(q, true)
  onChanged(sync)
  sync()
  addEventListener('popstate', (e) => {
    if (phone.matches || (e.state && e.state.side)) return
    const was = state.selected
    apply(new URLSearchParams(location.search), false)
    if (state.selected !== was) opened(state.selected)
    // The panes and the sidebar stay as they are: write them back into this entry.
    lastNav = encode().nav.toString()
    changed()
  })
}
