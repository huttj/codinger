// Attention data (a pilot): which session is on view, typing, reading and the cost of each.
// The record format, and what each field means, is at the top of server/attention.ts. Records go
// in batches (every 30 s, and when the page hides) to the machine of their session; each batch
// ends with a perf record of what each element cost this page. Each element has its own switch,
// per machine (Settings.attention; unset: off). The parts element is in store.ts queuedParts.

import { LOCAL, localId, machineOf, onChanged, state, urlOf } from './store.ts'
import type { AttentionEl, Part } from '../../shared/types.ts'
import { mfetch } from './e2e.ts'

const FLUSH_MS = 30_000
const TICK_MS = 1000
const INPUT_GAP = 5000     // a pause this long ends a burst of typing
const INPUT_ACTIVE = 2000  // gaps up to this long count as active typing
const ACT_GAP = 3000       // a pause this long ends a burst of scroll and pointer activity
const SAMPLES = [0.1, 0.3, 0.5, 0.7, 0.9]  // where on the transcript's height the reading sample looks
const LINE = 0.4           // the reading line

const tab = Math.random().toString(36).slice(2, 10)
const dev = matchMedia('(max-width: 720px), (pointer: coarse) and (max-width: 1024px)').matches ? 'phone' : 'desktop'
const via = () => state.web ? 'hub' : 'local'

type Rec = Record<string, unknown> & { k: string; sid: string | null }
type Cost = { ev: number; ms: number; recs: number; bytes: number }
type Box = { recs: Rec[]; cost: Partial<Record<AttentionEl, Cost>>; t0: number }

// One box of records for each machine, until the next flush.
const boxes = new Map<string, Box>()
const box = (m: string) => { let b = boxes.get(m); if (!b) boxes.set(m, b = { recs: [], cost: {}, t0: Date.now() }); return b }
const costOf = (m: string, el: AttentionEl) => box(m).cost[el] ??= { ev: 0, ms: 0, recs: 0, bytes: 0 }

const on = (el: AttentionEl, sid: string) => !!sid && state.machines[machineOf(sid)]?.settings.attention?.[el] === true

// Times a handler and counts it against its element on the session's machine.
function timed(el: AttentionEl, sid: string, fn: () => void) {
  const t = performance.now()
  fn()
  const c = costOf(machineOf(sid), el)
  c.ev++
  c.ms += performance.now() - t
}

function emit(el: AttentionEl, sid: string, r: Omit<Rec, 'sid'>) {
  const m = machineOf(sid)
  const rec = { ...r, sid: localId(sid) } as Rec
  box(m).recs.push(rec)
  const c = costOf(m, el)
  c.recs++
  c.bytes += JSON.stringify(rec).length + 1
}

// ---- views ----------------------------------------------------------------------------
// The session on view in a visible tab with focus; on a phone, not while the sidebar covers it.

let view: { sid: string; t0: number } | null = null
const viewing = () => document.visibilityState === 'visible' && document.hasFocus() && !state.page && !(dev === 'phone' && state.sideOpen) ? state.selected : ''

function syncView() {
  const sid = viewing()
  if (view?.sid === sid) return
  endView()
  view = sid ? { sid, t0: Date.now() } : null
}

// Writes the view span, with the reading and activity in it.
function endView() {
  const v = view
  if (!v) return
  view = null
  timed('views', v.sid, () => { if (on('views', v.sid)) emit('views', v.sid, { k: 'view', t0: v.t0, t1: Date.now(), dev, via: via(), tab }) })
  endReading(v.sid)
  endAct()
}

// ---- input ----------------------------------------------------------------------------

// The kind of field a text box is, from the cards around it; null: not one we count.
function fieldOf(el: Element): string | null {
  if (el.closest('.artifact-notes, .artifact-chat-first, [class*="artifact-chat"]')) return 'artifact'
  if (el.closest('.note-card')) return 'note'
  if (el.closest('.done-problem')) return 'done'
  if (el.closest('.ask-card, .draft-card')) return 'answer'
  if (el.closest('.rv-decide')) return 'review'
  if (el.closest('.rv-card')) return 'line'
  if (el.closest('.user-turn.editing')) return 'edit'
  if (el.closest('.composer')) return 'composer'
  return null
}

type Burst = { sid: string; f: string; t0: number; t1: number; n: number; act: number; del: number; paste: number }
let burst: Burst | null = null

function endBurst() {
  const b = burst
  burst = null
  if (b && on('input', b.sid)) emit('input', b.sid, { k: 'input', f: b.f, t0: b.t0, t1: b.t1, n: b.n, act: b.act, ...(b.del ? { del: b.del } : {}), ...(b.paste ? { paste: b.paste } : {}) })
}

function onInput(e: Event) {
  const sid = state.selected
  if (!on('input', sid)) return
  timed('input', sid, () => {
    const el = e.target as Element | null
    const f = el && fieldOf(el)
    if (!f) return
    const now = Date.now(), type = (e as InputEvent).inputType ?? ''
    if (burst && (burst.sid !== sid || burst.f !== f || now - burst.t1 >= INPUT_GAP)) endBurst()
    if (!burst) burst = { sid, f, t0: now, t1: now, n: 0, act: 0, del: 0, paste: 0 }
    const gap = now - burst.t1
    if (gap <= INPUT_ACTIVE) burst.act += gap
    burst.t1 = now
    burst.n++
    if (type.startsWith('delete')) burst.del++
    if (type === 'insertFromPaste' || type === 'insertFromDrop') burst.paste++
  })
}

// ---- reading --------------------------------------------------------------------------
// Each second the view is open: which messages fill the transcript, and which is at the reading line.

type Seen = { t0: number; t1: number; ms: number; mid: number }
let seen = new Map<string, Seen>()   // by message, for the session on view
let seenSid = ''
let lastSample = 0
let scroller: HTMLElement | null = null

function transcriptOf(sid: string): HTMLElement | null {
  if (scroller?.isConnected && scroller.querySelector(`[data-sid="${CSS.escape(sid)}"]`)) return scroller
  for (const el of document.querySelectorAll<HTMLElement>('.transcript')) if (el.querySelector(`[data-sid="${CSS.escape(sid)}"]`)) return scroller = el
  return scroller = null
}

function sample(sid: string) {
  const now = Date.now()
  const dt = lastSample && now - lastSample < TICK_MS * 3 ? now - lastSample : TICK_MS
  lastSample = now
  const t = transcriptOf(sid)
  if (!t) return
  if (seenSid !== sid) { endReading(seenSid); seenSid = sid }
  const r = t.getBoundingClientRect()
  if (r.height < 40) return
  const x = r.left + r.width / 2
  const at = (f: number) => document.elementFromPoint(x, r.top + r.height * f)?.closest<HTMLElement>(`[data-msg][data-sid="${CSS.escape(sid)}"]`)?.dataset.msg
  const add = (msg: string, ms: number, mid: number) => {
    const s = seen.get(msg) ?? { t0: now, t1: now, ms: 0, mid: 0 }
    s.t1 = now; s.ms += ms; s.mid += mid
    seen.set(msg, s)
  }
  for (const f of SAMPLES) { const m = at(f); if (m) add(m, dt / SAMPLES.length, 0) }
  const m = at(LINE)
  if (m) add(m, 0, dt)
}

// Writes what was read so far in a session (a message seen for under half a second is noise).
function endReading(sid: string) {
  if (!sid || sid !== seenSid) return
  const ok = on('reading', sid)
  for (const [msg, s] of seen) if (ok && s.ms + s.mid >= 500) emit('reading', sid, { k: 'read', msg, t0: s.t0, t1: s.t1, ms: Math.round(s.ms), mid: Math.round(s.mid) })
  seen = new Map()
  lastSample = 0
}

type Act = { sid: string; t0: number; t1: number; scr: number; dy: number; mv: number; clk: number }
let act: Act | null = null
const tops = new WeakMap<EventTarget, number>()

function endAct() {
  const a = act
  act = null
  if (a && on('reading', a.sid)) emit('reading', a.sid, { k: 'act', t0: a.t0, t1: a.t1, scr: a.scr, dy: Math.round(a.dy), mv: a.mv, clk: a.clk })
}

function activity(kind: 'scr' | 'mv' | 'clk', e?: Event) {
  const sid = view?.sid
  if (!sid || !on('reading', sid)) return
  timed('reading', sid, () => {
    const now = Date.now()
    if (act && (act.sid !== sid || now - act.t1 >= ACT_GAP)) endAct()
    act ??= { sid, t0: now, t1: now, scr: 0, dy: 0, mv: 0, clk: 0 }
    act.t1 = now
    act[kind]++
    if (kind === 'scr' && e?.target) {
      const el = e.target === document ? document.scrollingElement : e.target as Element
      const top = el ? el.scrollTop : 0
      const was = tops.get(e.target)
      if (was != null) act.dy += Math.abs(top - was)
      tops.set(e.target, top)
    }
  })
}

function onToggle(e: Event) {
  const d = e.target as HTMLElement
  if (!(d instanceof HTMLDetailsElement)) return
  const m = d.closest<HTMLElement>('[data-msg][data-sid]')
  const sid = m?.dataset.sid ?? ''
  if (!m || !on('reading', sid)) return
  timed('reading', sid, () => {
    const i = [...m.querySelectorAll('details')].indexOf(d as HTMLDetailsElement)
    emit('reading', sid, { k: 'det', msg: m.dataset.msg!, i, open: d.open ? 1 : 0, ts: Date.now() })
  })
}

// ---- parts: what the stamps add to the events file ------------------------------------

function onSent(e: Event) {
  const { sid, parts } = (e as CustomEvent<{ sid: string; parts: Part[] }>).detail
  if (!on('parts', sid)) return
  timed('parts', sid, () => {
    const c = costOf(machineOf(sid), 'parts')
    const stamp = (x: { createdAt?: number; editedAt?: number }) => {
      if (x.createdAt) { c.bytes += `,"createdAt":${x.createdAt}`.length; c.recs++ }
      if (x.editedAt) c.bytes += `,"editedAt":${x.editedAt}`.length
    }
    for (const p of parts) {
      stamp(p)
      if (p.kind === 'done' || p.kind === 'dismiss') p.items.forEach(stamp)
      if (p.kind === 'review') { p.files.forEach(stamp); p.comments.forEach(stamp) }
    }
  })
}

// ---- batches --------------------------------------------------------------------------

function flush(leaving = false) {
  // Open spans go now, and start again (a long view gives a record each flush, not one at its end).
  const sid = view?.sid
  endView()
  if (sid && !leaving) view = { sid, t0: Date.now() }
  endBurst()
  endAct()
  const now = Date.now()
  for (const [m, b] of boxes) {
    boxes.delete(m)
    const el = Object.fromEntries(Object.entries(b.cost).map(([k, c]) => [k, { ...c, ms: Math.round(c.ms * 100) / 100 }]))
    if (!b.recs.length && !Object.keys(el).length) continue
    const recs = [...b.recs, { k: 'perf', sid: null, t0: b.t0, t1: now, dev, via: via(), tab, el }]
    // No error shows for this: the data is not worth a message to you.
    mfetch(urlOf('/api/attention', m), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recs }), keepalive: leaving }).catch(() => {})
  }
}

function tick() {
  syncView()
  if (burst && Date.now() - burst.t1 >= INPUT_GAP) endBurst()
  if (act && Date.now() - act.t1 >= ACT_GAP) endAct()
  const sid = view?.sid
  if (sid && on('reading', sid)) timed('reading', sid, () => sample(sid))
}

let started = false
export function startAttention() {
  if (started || state.share) return
  started = true
  // Each change of the page's state (many a second while an agent writes): did the session on view change?
  onChanged(() => {
    const t = performance.now(), sid = view?.sid ?? ''
    if (sid !== viewing()) syncView()
    const s = sid || view?.sid
    if (s) { const c = costOf(machineOf(s), 'views'); c.ev++; c.ms += performance.now() - t }
  })
  document.addEventListener('visibilitychange', () => { syncView(); if (document.visibilityState === 'hidden') flush(true) })
  window.addEventListener('focus', syncView)
  window.addEventListener('blur', syncView)
  window.addEventListener('pagehide', () => flush(true))
  document.addEventListener('input', onInput, true)
  document.addEventListener('focusout', () => { if (burst) endBurst() }, true)
  document.addEventListener('scroll', (e) => activity('scr', e), { capture: true, passive: true })
  document.addEventListener('pointermove', () => activity('mv'), { capture: true, passive: true })
  document.addEventListener('pointerdown', () => activity('clk'), { capture: true, passive: true })
  document.addEventListener('toggle', onToggle, true)
  window.addEventListener('codinger:sent', onSent)
  setInterval(tick, TICK_MS)
  setInterval(() => flush(), FLUSH_MS)
  syncView()
}

// The sums for Settings → Attention data (server/attention.ts attentionStats).
export const statsUrl = (m = LOCAL, days = 7) => urlOf(`/api/attention/stats?days=${days}`, m)
