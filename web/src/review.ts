// The changes for review (the For review section of the Files tab, components/Review.tsx): a group is
// the files of a <review> tag in a reply (the agent asks for a decision), or else the files the agent
// wrote or edited in one turn. Your verdicts wait as drafts (store.ts VerdictDraft) until you send;
// then the sent message keeps them (a 'review' part).

import type { Event } from '../../shared/types.ts'
import type { Verdict } from '../../shared/review.ts'
import { reviewsOf } from '../../shared/blocks.ts'
import { splitPastes } from '../../shared/pastes.ts'
import { addDraft, changed, draftsChanged, draftsOf, localId, machineOf, media, removeDraft, state, uid, type LineDraft, type VerdictDraft } from './store.ts'

// key: for a turn, the seq of the message that started it ('0' before the first one); for a <review>
// tag, "<seq>.<block>:r<n>" (its message and its place in it). asked: the agent asked with a tag.
export type Group = { key: string; label: string; ts: number; files: string[]; live: boolean; asked?: boolean; text?: string }

const EDIT = /^(Write|Edit|MultiEdit|NotebookEdit)$/
// The agent's own notes and memory are not changes to review.
const own = (p: string) => /[\\/]\.codinger[\\/]notes[\\/]/.test(p) || (!!state.home && p.startsWith(`${state.home}/.claude/`))

const firstWords = (e: Extract<Event, { t: 'user' }>) => {
  const p = e.parts.find((x) => x.kind === 'text' && x.text.trim()) ?? e.parts.find((x) => x.kind === 'mail')
  if (p?.kind === 'mail') return `Message from ${p.title}`
  // An image in the message (markdown) is no words for its name. A paste gives its words; the
  // marks of markdown (fences, headings, emphasis, links, lists, quotes) are not shown.
  const raw = p?.text ?? ''
  const t = splitPastes(raw).map((c) => 'paste' in c ? c.paste : c.text).join(' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(`{3,}|~{3,}).*$/gm, ' ')
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\s+/g, ' ').trim()
  return t ? (t.length > 60 ? t.slice(0, 60) + '…' : t) : /!\[/.test(raw) ? 'An image' : 'Your replies'
}

// A path in a <review> tag: absolute, ~/, or under the session's folder.
export const resolve = (p: string, cwd: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p
  : p.startsWith('~/') && state.home ? state.home + p.slice(1)
  : cwd + '/' + p.replace(/^\.\//, '')

// The groups, newest first. busy: the agent still works on the last turn. The files of a turn that
// a <review> tag in it names are in that group, not in the turn's.
// The result is kept for each list of events (the store makes a new list when the events change):
// a call parses every message of the transcript, and the items of a session call it for each review
// at each render (items.ts noChangesLeft, replacedBy, reviewDone). With a long transcript and a
// working agent, that kept a tab at 100% of a CPU core. Callers must not change the result.
const grouped = new WeakMap<Event[], Map<string, Group[]>>()
export function groupsOf(sid: string, cwd: string, busy: boolean): Group[] {
  const events = state.events[sid]
  if (!events) return buildGroups(sid, cwd, busy)
  let byArgs = grouped.get(events)
  if (!byArgs) grouped.set(events, byArgs = new Map())
  const key = `${cwd}\n${busy}\n${state.home}`
  let hit = byArgs.get(key)
  if (!hit) byArgs.set(key, hit = buildGroups(sid, cwd, busy))
  return hit
}
function buildGroups(sid: string, cwd: string, busy: boolean): Group[] {
  const out: Group[] = []
  let cur: Group = { key: '0', label: 'Start of the session', ts: 0, files: [], live: false }
  let asked: Group[] = []
  const close = () => {
    const named = new Set(asked.flatMap((g) => g.files))
    cur.files = cur.files.filter((f) => !named.has(f))
    if (cur.files.length) out.push(cur)
    out.push(...asked)
    asked = []
  }
  for (const e of state.events[sid] ?? []) {
    if (e.t === 'user') { close(); cur = { key: String(e.seq), label: firstWords(e), ts: e.ts, files: [], live: false }; continue }
    if (e.t !== 'assistant' || e.synthetic) continue
    e.blocks.forEach((b, i) => {
      if (b.type === 'text') reviewsOf(b.text).forEach((r, n) => asked.push({ key: `${e.seq}.${i}:r${n + 1}`, label: r.title || 'Review', ts: e.ts, files: r.files.map((f) => resolve(f, cwd)), live: false, asked: true, text: r.text }))
      if (b.type !== 'tool_use' || !EDIT.test(b.name)) return
      const p = b.input?.file_path ?? b.input?.notebook_path
      if (typeof p === 'string' && !own(p) && !cur.files.includes(p)) cur.files.push(p)
    })
  }
  if (busy) cur.live = true
  close()
  return out.reverse()
}

const k = (group: string, path: string) => `${group}\n${path}`

// The verdicts sent before, by group and file; the last one wins.
function sentOf(sid: string): Map<string, Verdict> {
  const out = new Map<string, Verdict>()
  for (const e of state.events[sid] ?? []) if (e.t === 'user') for (const p of e.parts) if (p.kind === 'review') for (const f of p.files) if (f.verdict) out.set(k(f.group, f.path), f.verdict)
  return out
}

// What each file of each group has: your draft, or else what you sent; a file without a verdict of its
// own has the decision on its whole review (path ''). The decision itself: path ''.
// own: only the file's own verdict, without the decision on its review.
export function verdictsOf(sid: string, own = false): (group: string, path: string) => { verdict?: Verdict; sent: boolean } {
  const sent = sentOf(sid)
  const drafts = new Map(draftsOf(sid).flatMap((d) => d.kind === 'verdict' && d.verdict ? [[k(d.group, d.path), d.verdict] as const] : []))
  return (group, path) => {
    const d = drafts.get(k(group, path)) ?? (own ? undefined : drafts.get(k(group, '')))
    if (d) return { verdict: d, sent: false }
    const s = sent.get(k(group, path)) ?? (own ? undefined : sent.get(k(group, '')))
    return { verdict: s, sent: !!s }
  }
}

// A click on the verdict a file has takes your draft back; a verdict equal to the sent one is no draft.
// path '': the decision on a whole review, rel its title; its note stays when the verdict changes.
export function setVerdict(sid: string, group: string, path: string, rel: string, verdict: Verdict | null) {
  const sent = sentOf(sid).get(k(group, path))
  const had = draftsOf(sid).find((d): d is VerdictDraft => d.kind === 'verdict' && d.group === group && d.path === path)
  state.drafts[sid] = draftsOf(sid).filter((d) => d !== had)
  // A note stays without a verdict.
  if ((verdict && (verdict !== sent || had?.text)) || (!verdict && had?.text)) state.drafts[sid].push({ id: uid(), kind: 'verdict', group, path, rel, ...(verdict ? { verdict } : {}), ...(had?.text ? { text: had.text } : {}), createdAt: Date.now() } satisfies VerdictDraft)
  changed()
}

// Your note on a whole review, with your decision or before it.
export const decisionOf = (sid: string, group: string) => draftsOf(sid).find((d): d is VerdictDraft => d.kind === 'verdict' && d.group === group && !d.path)
export function setDecisionText(sid: string, group: string, label: string, text: string) {
  const before = draftsOf(sid)
  const d = decisionOf(sid, group)
  if (d) state.drafts[sid] = draftsOf(sid).flatMap((x) => x !== d ? [x] : d.verdict || text ? [{ ...d, text, editedAt: Date.now() }] : [])
  else if (text) state.drafts[sid] = [...draftsOf(sid), { id: uid(), kind: 'verdict', group, path: '', rel: label, text, createdAt: Date.now() } satisfies VerdictDraft]
  draftsChanged(sid, before)
}

export const linesOf = (sid: string, path: string) => draftsOf(sid).filter((d): d is LineDraft => d.kind === 'line' && d.path === path)

export function addLine(sid: string, c: Omit<LineDraft, 'id' | 'kind' | 'createdAt'>) {
  // A comment you did not write goes when you start another.
  for (const d of draftsOf(sid)) if (d.kind === 'line' && !d.text.trim()) removeDraft(sid, d.id)
  addDraft(sid, { id: uid(), kind: 'line', createdAt: Date.now(), ...c })
}

export function updateLine(sid: string, id: string, patch: Partial<Pick<LineDraft, 'text' | 'verdict'>>) {
  const before = draftsOf(sid)
  state.drafts[sid] = draftsOf(sid).map((d) => d.id === id && d.kind === 'line' ? { ...d, ...patch, ...(patch.text != null ? { editedAt: Date.now() } : {}) } : d)
  draftsChanged(sid, before)
}

// The files of each session's folder with changes git has not committed (relative to the folder when
// they are in it); null: no git repository, or not known yet. Asked again 1.5 s after the agent did
// more, and when it is older than 15 s (a commit you made yourself).
const pending = new Map<string, { n: number; at: number; files: Set<string> | null; timer?: number }>()
export function uncommittedOf(sid: string): Set<string> | null {
  const n = state.events[sid]?.length ?? 0
  const had = pending.get(sid) ?? { n: -1, at: 0, files: null }
  if (had.timer || (had.n === n && Date.now() - had.at < 15000)) return had.files
  had.timer = window.setTimeout(() => {
    void fetch(media(`/api/sessions/${localId(sid)}/uncommitted`, machineOf(sid)))
      .then((r) => r.ok ? r.json() : { files: null })
      .then((j: { files: string[] | null }) => { pending.set(sid, { n, at: Date.now(), files: j.files ? new Set(j.files) : null }); changed() })
      .catch(() => { pending.set(sid, { n, at: Date.now(), files: null }) })
  }, had.n < 0 ? 0 : 1500)
  pending.set(sid, had)
  return had.files
}

// The decision on a whole review the agent asked for (path ''): Approve approves all its files, Reject
// rejects all of them. Taking the decision back takes back the files' verdicts that followed it.
export function decide(sid: string, g: { key: string; label: string; files: string[] }, rel: (p: string) => string, verdict: Verdict | null) {
  const had = verdictsOf(sid)(g.key, '').verdict
  setVerdict(sid, g.key, '', g.label, verdict)
  if (verdict) for (const f of g.files) setVerdict(sid, g.key, f, rel(f), verdict)
  else if (had) for (const f of g.files) if (draftsOf(sid).some((d) => d.kind === 'verdict' && d.group === g.key && d.path === f && d.verdict === had)) setVerdict(sid, g.key, f, rel(f), null)
}

// A verdict on one file of a group: when all its files then have the same verdict, the group has it
// too; when they stop having the same, a decision that only followed them goes.
export function setFileVerdict(sid: string, g: { key: string; label: string; files: string[] }, path: string, rel: (p: string) => string, verdict: Verdict | null) {
  const own = (of: ReturnType<typeof verdictsOf>) => {
    const vs = g.files.map((f) => of(g.key, f).verdict)
    return vs.length && vs.every((v) => v && v === vs[0]) ? vs[0] : undefined
  }
  const before = own(verdictsOf(sid, true))
  const decision = verdictsOf(sid)(g.key, '').verdict
  setVerdict(sid, g.key, path, rel(path), verdict)
  const after = own(verdictsOf(sid, true))
  if (after && after !== decision) setVerdict(sid, g.key, '', g.label, after)
  else if (!after && decision && decision === before) setVerdict(sid, g.key, '', g.label, null)
}

// Where a review the agent asked for stands. done: you decided on it, or gave each of its files a
// verdict; mixed: some approved and some rejected, which counts as a partial reject.
export type ReviewStatus = { done: boolean; mixed: boolean; sent: boolean; verdict?: Verdict; word: string }
export function reviewStatus(sid: string, g: { key: string; files: string[] }): ReviewStatus {
  const d = verdictsOf(sid)(g.key, '')
  if (d.verdict) return { done: true, mixed: false, sent: d.sent, verdict: d.verdict, word: d.verdict === 'approve' ? 'approved' : 'rejected' }
  const own = verdictsOf(sid, true)
  const vs = g.files.map((f) => own(g.key, f))
  if (!vs.length || vs.some((v) => !v.verdict)) return { done: false, mixed: false, sent: false, word: 'waiting for you' }
  const mixed = vs.some((v) => v.verdict !== vs[0].verdict)
  const verdict = mixed ? 'reject' : vs[0].verdict
  return { done: true, mixed, sent: vs.every((v) => v.sent), verdict, word: mixed ? 'partly rejected' : verdict === 'approve' ? 'approved' : 'rejected' }
}

// A review the agent asked for whose files have no changes left that git has not committed: the work
// was committed or thrown away, so nothing is left to decide. Only for files in the session's folder,
// whose state git knows; false while that is not known yet.
export function noChangesLeft(sid: string, key: string): boolean {
  const cwd = state.sessions.find((s) => s.id === sid)?.cwd ?? ''
  const g = groupsOf(sid, cwd, false).find((x) => x.key === key)
  const git = uncommittedOf(sid)
  if (!g || !git || !cwd || !g.files.length) return false
  return g.files.every((f) => f.startsWith(cwd + '/') && !git.has(f.slice(cwd.length + 1)))
}

// A review the agent asked for that a newer review replaces: a later <review> tag names all its files
// again. The key of the newest such review, or null.
export function replacedBy(sid: string, key: string): string | null {
  const cwd = state.sessions.find((s) => s.id === sid)?.cwd ?? ''
  const asked = groupsOf(sid, cwd, false).filter((g) => g.asked)   // newest first
  const i = asked.findIndex((g) => g.key === key)
  const files = asked[i]?.files ?? []
  if (!files.length) return null
  return asked.slice(0, i).find((g) => files.every((f) => g.files.includes(f)))?.key ?? null
}

// The same for an item of the Issues tab (items.ts), by its key: its group of the session's reviews.
export function reviewDone(sid: string, key: string): boolean {
  const cwd = state.sessions.find((s) => s.id === sid)?.cwd ?? ''
  const g = groupsOf(sid, cwd, false).find((x) => x.key === key)
  return !!g && reviewStatus(sid, g).done
}
