// A search of the transcripts, for the palette (web/src/components/Palette.tsx): the text of each
// message (what you wrote, what the agent said, the messages of other sessions), not the tools.
// It reads Codinger's copy of each transcript (store.ts eventsFile) once and keeps only the text;
// a file that grew since is read from where the last read ended (the files only grow, except when
// a session is reset, which writes the file anew), so a search after a turn reads only that turn.

import fs from 'node:fs'
import type { Event, Part } from '../shared/types.ts'
import { isReaction } from '../shared/emoji.ts'
import { plainFor } from '../shared/plainmd.ts'
import { eventsFile } from './store.ts'

// replies: the parts of your message that the chat folds into one line (comments, reactions, answers...);
// own: the text of its other parts. Only on a message with such parts; text has all of it, for the search.
export type Msg = { seq: number; ts: number; who: 'you' | 'agent' | 'session'; from?: string; text: string; own?: string; replies?: Part[] }
type Doc = { size: number; msgs: Msg[]; lower: string[] }
const docs = new Map<string, Doc>()

// The text of one event, as a message; null for tools and events with no text.
export function msgOf(e: Event): Msg | null {
  if (e.t === 'user') {
    // A reaction (an emoji alone) is not text to find or to show in a result.
    const textOf = (parts: Part[]) => parts.map((p) => typeof p.text === 'string' && !((p.kind === 'note' || p.kind === 'artifact') && isReaction(p.text)) ? p.text : '').filter((t) => t.trim()).join('\n\n')
    const text = textOf(e.parts)
    // As the chat splits them (Transcript.tsx: UserMessage).
    const plain = (p: Part) => p.kind === 'text' || p.kind === 'mail'
    const replies = e.parts.filter((p) => !plain(p))
    if (!text.trim() && !replies.length) return null
    const mail = e.parts.find((p) => p.kind === 'mail')
    return { seq: e.seq, ts: e.ts, who: mail || (e.from && e.from !== 'codinger') ? 'session' : 'you', from: mail && 'title' in mail ? mail.title : e.from, text, ...(replies.length ? { own: textOf(e.parts.filter(plain)), replies } : {}) }
  }
  if (e.t === 'assistant' && !e.synthetic) {
    const text = e.blocks.map((b) => b.type === 'text' ? b.text : '').filter((t) => t.trim()).join('\n\n')
    return text.trim() ? { seq: e.seq, ts: e.ts, who: 'agent', text } : null
  }
  return null
}

function docOf(id: string): Doc {
  const file = eventsFile(id)
  let size = 0
  try { size = fs.statSync(file).size } catch { docs.delete(id); return { size: 0, msgs: [], lower: [] } }
  let d = docs.get(id)
  if (d && d.size === size) return d
  if (!d || size < d.size) d = { size: 0, msgs: [], lower: [] }
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(size - d.size)
    fs.readSync(fd, buf, 0, buf.length, d.size)
    // Only whole lines: a turn may be part way through its write.
    const end = buf.lastIndexOf(0x0a)
    if (end < 0) return d
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      if (!line.trim()) continue
      let e: Event
      try { e = JSON.parse(line) } catch { continue }
      const m = msgOf(e)
      if (m) { d.msgs.push(m); d.lower.push(m.text.toLowerCase()) }
    }
    d.size += end + 1
  } finally { fs.closeSync(fd) }
  docs.set(id, d)
  return d
}

// Each word of the query in the message; the whole query as one phrase counts as better.
const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean)
export function hits(text: string, q: string): boolean {
  const t = text.toLowerCase()
  return words(q).every((w) => t.includes(w))
}

// A short piece of the text around the first word of the query found in it, on one line, without its markdown.
export function snippet(text: string, q: string, before = 40, after = 80): string {
  const t = plainFor(text, words(q)).replace(/\s+/g, ' ').trim(), low = t.toLowerCase()
  const phrase = low.indexOf(q.toLowerCase().trim())
  const at = phrase >= 0 ? phrase : Math.max(0, ...words(q).map((w) => low.indexOf(w)).filter((i) => i >= 0).slice(0, 1))
  const from = Math.max(0, at - before), to = Math.min(t.length, at + q.length + after)
  return `${from > 0 ? '…' : ''}${t.slice(from, to)}${to < t.length ? '…' : ''}`
}

export type Found = { id: string; seq: number; snippet: string; count: number }

// The sessions whose transcript has the query, each with its latest message that has it and how
// many messages have it. ids: the sessions this caller may see.
export function searchTranscripts(ids: string[], q: string, max = 60): Found[] {
  const ws = words(q)
  if (!ws.length || q.trim().length < 3) return []
  const out: (Found & { ts: number })[] = []
  for (const id of ids) {
    const d = docOf(id)
    let last = -1, count = 0
    for (let i = 0; i < d.lower.length; i++) if (ws.every((w) => d.lower[i].includes(w))) { count++; last = i }
    if (last >= 0) out.push({ id, seq: d.msgs[last].seq, ts: d.msgs[last].ts, snippet: snippet(d.msgs[last].text, q), count })
  }
  return out.sort((a, b) => b.ts - a.ts).slice(0, max).map(({ ts: _, ...f }) => f)
}

// The part of a long text around the query, cut at line breaks, so its markdown stays whole.
function around(text: string, q: string): string {
  const low = text.toLowerCase(), phrase = low.indexOf(q.toLowerCase().trim())
  const at = phrase >= 0 ? phrase : Math.max(0, ...words(q).map((w) => low.indexOf(w)).filter((i) => i >= 0).slice(0, 1))
  let from = Math.max(0, at - 600), to = Math.min(text.length, at + 1000)
  const a = text.indexOf('\n', from)
  if (from > 0 && a >= 0 && a < at) from = a + 1
  const b = text.lastIndexOf('\n', to)
  if (to < text.length && b > at) to = b
  return `${from > 0 ? '…\n\n' : ''}${text.slice(from, to)}${to < text.length ? '\n\n…' : ''}`
}

// What the palette's preview shows of one session: some messages around the one at seq, or the
// latest one that has q, or the last ones. Long texts are cut; the message at seq keeps the part with q.
export function previewOf(id: string, q: string, seq: number | null): { msgs: Msg[]; hit: number | null; total: number } {
  const msgs = docOf(id).msgs
  let at = seq != null ? msgs.findIndex((m) => m.seq === seq) : -1
  if (at < 0 && q.trim()) at = msgs.findLastIndex((m) => hits(m.text, q))
  const hit = at >= 0 ? msgs[at].seq : null
  const end = at >= 0 ? Math.min(msgs.length, at + 3) : msgs.length
  const start = Math.max(0, (at >= 0 ? at : end) - 3)
  const cut = ({ own, ...all }: Msg): Msg => {
    const m = own != null ? { ...all, text: own } : all
    if (m.text.length <= 1600) return m
    if (m.seq === hit && hits(m.text, q)) return { ...m, text: around(m.text, q) }
    return { ...m, text: m.text.slice(0, 1600) + ' …' }
  }
  return { msgs: msgs.slice(start, end).map(cut), hit, total: msgs.length }
}
