// Attention data (a pilot): how much of your attention each session takes. The page
// (web/src/attention.ts) sends records in batches to POST /api/attention on the machine of each
// session (through web.codinger.app too); this module appends them to one JSONL file per local day:
// ~/.codinger/attention/YYYY-MM-DD.jsonl. GET /api/attention/stats?days=7 sums the size and the
// cost of each element, for Settings → Attention data.
//
// Each element has its own switch (Settings.attention: parts, views, input, reading; unset: off, so a new install keeps nothing).
// Every record is one JSON line with k (its kind) and sid (the session's id on this machine; null
// for perf). Times are ms since the epoch (Date.now() in the browser); durations are ms.
//
//   views    {k:'view', sid, t0, t1, dev, via, tab}
//            The session was on view in a visible tab with focus (on a phone: the sidebar not over
//            it), from t0 to t1. dev: 'desktop' | 'phone'; via: 'local' (the machine's own page) |
//            'hub' (web.codinger.app); tab: a random id for each page load.
//   input    {k:'input', sid, f, t0, t1, n, act, del?, paste?}
//            A burst of typing in one field: from the first change t0 to the last t1; a gap of 5 s
//            or more, or a blur, ends it. f: 'composer' | 'note' | 'answer' | 'artifact' |
//            'review' | 'line' | 'done' | 'edit'. n: input events (about one per key; works with
//            phone keyboards); act: the sum of the gaps of 2 s or less (active typing); del: deletes;
//            paste: pastes. Never any text.
//   reading  {k:'read', sid, msg, t0, t1, ms, mid}
//            One message of the transcript (msg: "<seq>.<part>", as data-msg) on view between t0
//            and t1 (first and last sample). Sampled once a second while the view is open: ms is the
//            time weighted by the share of the transcript's height it filled (5 sample points),
//            mid the time it was at the reading line (40% of the height). One record for each
//            message and flush (about 30 s), so a long read gives a few records; add them up.
//            {k:'act', sid, t0, t1, scr, dy, mv, clk}
//            A burst of activity on the page: scroll events (scr) and the pixels they moved (dy),
//            pointer moves (mv) and presses (clk). A gap of 3 s ends it. Pauses are the gaps
//            between bursts inside a view span.
//            {k:'det', sid, msg, i, open, ts}
//            A <details> in a message opened (open 1) or closed (open 0); i: its index in the message.
//   (all)    {k:'perf', sid:null, t0, t1, dev, via, tab, el:{<element>:{ev, ms, recs, bytes}}, srv}
//            One for each batch: what each element cost the page from t0 to t1. ev: DOM events and
//            samples handled; ms: time in their handlers; recs and bytes: the records it made (for
//            parts: the bytes the stamps added to the events file). srv: ms this module took for
//            the batch.
//
// The parts element writes nothing here: it adds createdAt and editedAt to each Part of a user
// event in events/<sid>.jsonl (shared/types.ts Stamps), and the composer text's first and last keystroke.

import fs from 'node:fs'
import path from 'node:path'
import { DATA } from './store.ts'
import type { AttentionEl } from '../shared/types.ts'

const DIR = path.join(DATA, 'attention')

// The fields each kind may have, and their type: n a number, s a short string.
const FIELDS: Record<string, Record<string, 'n' | 's'>> = {
  view: { t0: 'n', t1: 'n', dev: 's', via: 's', tab: 's' },
  input: { t0: 'n', t1: 'n', f: 's', n: 'n', act: 'n', del: 'n', paste: 'n' },
  read: { t0: 'n', t1: 'n', msg: 's', ms: 'n', mid: 'n' },
  act: { t0: 'n', t1: 'n', scr: 'n', dy: 'n', mv: 'n', clk: 'n' },
  det: { ts: 'n', msg: 's', i: 'n', open: 'n' },
  perf: { t0: 'n', t1: 'n', dev: 's', via: 's', tab: 's' },
}
export const ELEMENT: Record<string, AttentionEl | 'perf'> = { view: 'views', input: 'input', read: 'reading', act: 'reading', det: 'reading', perf: 'perf' }
const ELEMENTS: AttentionEl[] = ['parts', 'views', 'input', 'reading']

const dayOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// One record as it goes in the file, or null when it is not one we know.
function clean(r: any): Record<string, unknown> | null {
  const f = r && typeof r === 'object' ? FIELDS[r.k] : undefined
  if (!f) return null
  const out: Record<string, unknown> = { k: r.k, sid: r.k === 'perf' ? null : typeof r.sid === 'string' && /^[\w-]{1,64}$/.test(r.sid) ? r.sid : undefined }
  if (out.sid === undefined) return null
  for (const [key, t] of Object.entries(f)) {
    const v = r[key]
    if (t === 'n' && Number.isFinite(v)) out[key] = Math.round(v)
    else if (t === 's' && typeof v === 'string' && v.length <= 64) out[key] = v
  }
  if (!Number.isFinite(out.t0 ?? out.ts)) return null
  if (r.k === 'perf' && r.el && typeof r.el === 'object') {
    out.el = Object.fromEntries(ELEMENTS.filter((e) => r.el[e]).map((e) => [e, Object.fromEntries(['ev', 'ms', 'recs', 'bytes'].map((x) => [x, Math.round((Number(r.el[e][x]) || 0) * 100) / 100]))]))
  }
  return out
}

// A batch from the page: { recs: [...] }. Returns how many records went in.
export function recordAttention(body: any): { n: number } {
  const t = performance.now()
  const recs: any[] = Array.isArray(body?.recs) ? body.recs.slice(0, 5000) : []
  const byDay = new Map<string, string[]>()
  let perf: Record<string, unknown> | null = null
  for (const r of recs) {
    const c = clean(r)
    if (!c) continue
    if (c.k === 'perf') { perf = c; continue }
    const day = dayOf(Number(c.t0 ?? c.ts))
    byDay.set(day, [...byDay.get(day) ?? [], JSON.stringify(c)])
  }
  fs.mkdirSync(DIR, { recursive: true })
  let n = 0
  const write = () => { for (const [day, lines] of byDay) { fs.appendFileSync(path.join(DIR, `${day}.jsonl`), lines.join('\n') + '\n'); n += lines.length } }
  write()
  // The perf record goes last, with the time this batch took here.
  if (perf) {
    perf.srv = Math.round((performance.now() - t) * 100) / 100
    byDay.clear()
    byDay.set(dayOf(Number(perf.t0)), [JSON.stringify(perf)])
    write()
  }
  return { n }
}

export type AttentionDay = {
  day: string
  // For each element: the bytes and records in the file (parts: the bytes the stamps added to the
  // events files); ev and ms: DOM events and handler time in the pages; min: the minutes the pages'
  // batches covered (for events per minute).
  el: Record<AttentionEl, { bytes: number; recs: number; ev: number; ms: number }>
  perfBytes: number; min: number; srvMs: number; viewMin: number
}

// The last `days` days that have a file, newest first.
export function attentionStats(days = 7): AttentionDay[] {
  let files: string[] = []
  try { files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().reverse().slice(0, Math.max(1, Math.min(60, days))) } catch { return [] }
  return files.map((f) => {
    const el = Object.fromEntries(ELEMENTS.map((e) => [e, { bytes: 0, recs: 0, ev: 0, ms: 0 }])) as AttentionDay['el']
    const out: AttentionDay = { day: f.slice(0, 10), el, perfBytes: 0, min: 0, srvMs: 0, viewMin: 0 }
    for (const line of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n')) {
      if (!line) continue
      let r: any
      try { r = JSON.parse(line) } catch { continue }
      const e = ELEMENT[r.k]
      const bytes = Buffer.byteLength(line) + 1
      if (e === 'perf') {
        out.perfBytes += bytes
        out.min += Math.max(0, r.t1 - r.t0) / 60_000
        out.srvMs += r.srv ?? 0
        for (const x of ELEMENTS) {
          const p = r.el?.[x]
          if (!p) continue
          el[x].ev += p.ev; el[x].ms += p.ms
          // Parts write to the events files: the page counts those bytes.
          if (x === 'parts') { el.parts.bytes += p.bytes; el.parts.recs += p.recs }
        }
      } else if (e) {
        el[e].bytes += bytes; el[e].recs++
        if (r.k === 'view') out.viewMin += Math.max(0, r.t1 - r.t0) / 60_000
      }
    }
    return out
  })
}
