// A preview of one session: its critter, name and folder, and some of its messages. The palette
// (Palette.tsx) shows it beside the results for the session marked there. With a query, it shows the latest message that
// has the query (or the message at seq, which the search of the transcripts found), with each place
// that matches marked; without one, the last messages.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Part, SessionMeta } from '../../../shared/types.ts'
import { api, state } from '../store.ts'
import { fatigue, renderText, timeAgo } from '../util.ts'
import { Mascot } from './Mascot.tsx'
import { AssistantMessage } from './AssistantMessage.tsx'
import { WithPastes } from './Paste.tsx'
import { ltr } from './FileView.tsx'
import { ChevronIcon } from './Icons.tsx'
import { PartHead, repliesSummary } from './Transcript.tsx'

type Msg = { seq: number; ts: number; who: 'you' | 'agent' | 'session'; from?: string; text: string; replies?: Part[] }
type Preview = { msgs: Msg[]; hit: number | null; total: number }

const STATUS: Record<string, string> = { idle: 'Idle', working: 'Working', waiting: 'Waiting for you', asking: 'Asking you', permission: 'Needs permission', error: 'Error' }

// The words of a query to mark: the whole query where it is in the text, else each word of two or more letters.
function termsIn(text: string, q: string): string[] {
  const phrase = q.trim().toLowerCase()
  if (!phrase) return []
  if (text.toLowerCase().includes(phrase)) return [phrase]
  return phrase.split(/\s+/).filter((w) => w.length >= 2)
}
// The replies to show under the line that folds them: in the message the query found, those with
// a word of the query in their text, when the message's own text does not have it.
function foundIn(m: Msg, q: string): Part[] {
  const ws = q.toLowerCase().split(/\s+/).filter(Boolean), has = (t: string) => ws.some((w) => t.toLowerCase().includes(w))
  return !ws.length || has(m.text) ? [] : (m.replies ?? []).filter((p) => has(p.text))
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Put each place in root's text that matches q in a <mark class="pv-mark">. Returns the first one.
export function markHits(root: HTMLElement, q: string): HTMLElement | null {
  const terms = termsIn(root.textContent ?? '', q)
  if (!terms.length) return null
  const re = new RegExp(terms.map(escapeRe).join('|'), 'gi')
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!(n.parentElement?.closest('mark.pv-mark'))) nodes.push(n as Text)
  let first: HTMLElement | null = null
  for (const t of nodes) {
    const s = t.data
    re.lastIndex = 0
    if (!re.test(s)) continue
    re.lastIndex = 0
    const frag = document.createDocumentFragment()
    let at = 0
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (m.index > at) frag.append(s.slice(at, m.index))
      const mk = document.createElement('mark')
      mk.className = 'pv-mark'
      mk.textContent = m[0]
      frag.append(mk)
      first ??= mk
      at = m.index + m[0].length
    }
    frag.append(s.slice(at))
    t.replaceWith(frag)
  }
  return first
}

// Scroll box so that el shows in its middle (not with scrollIntoView, which also scrolls what is around box).
export function centerIn(box: HTMLElement, el: HTMLElement) {
  const b = box.getBoundingClientRect(), r = el.getBoundingClientRect()
  box.scrollTop += r.top - b.top - (b.height - r.height) / 2
}

export function SessionPreview({ s, q = '', seq }: { s: SessionMeta; q?: string; seq?: number }) {
  const [data, setData] = useState<(Preview & { key: string }) | null>(null)
  const key = `${s.id}\n${q.trim()}\n${seq ?? ''}\n${s.lastActivity}`
  useEffect(() => {
    let gone = false
    const p = new URLSearchParams()
    if (q.trim()) p.set('q', q.trim())
    if (seq != null) p.set('seq', String(seq))
    // A short wait, so arrows held down over many rows do not ask for each one.
    const t = setTimeout(() => void api<Preview>(`/api/sessions/${s.id}/preview?${p}`, 'GET').then((d) => { if (!gone) setData({ ...d, key }) }).catch(() => {}), 90)
    return () => { gone = true; clearTimeout(t) }
  }, [key])

  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = body.current
    if (!el || !data) return
    const hit = data.hit != null ? el.querySelector<HTMLElement>(`[data-seq="${data.hit}"]`) : null
    const first = hit && q.trim() ? markHits(hit, q) : null
    // A match inside a closed section (<details>) opens it, so the match shows.
    for (let d = first?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true
    if (first ?? hit) centerIn(el, (first ?? hit)!)
    else el.scrollTop = el.scrollHeight
    // The ring the chat shows on a message it jumps to (styles.css: .flash).
    hit?.firstElementChild?.classList.add('flash')
  }, [data])

  const home = (p: string) => state.home && p.startsWith(state.home) ? '~' + p.slice(state.home.length) : p
  const stale = data && data.key.split('\n')[0] !== s.id
  return (
    <div className="pv" data-pid="session-preview">
      <div className="pv-head">
        <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={30} child={!!s.parentId} starred={s.starred} />
        <div className="pv-names">
          <div className="pv-title">{s.title}</div>
          <div className="pv-sub">{ltr(home(s.cwd))}</div>
          <div className="pv-sub">{[s.archived ? 'Archived' : STATUS[s.status] ?? s.status, timeAgo(s.lastActivity), data && !stale ? `${data.total} ${data.total === 1 ? 'message' : 'messages'}` : null].filter(Boolean).join(' · ')}</div>
        </div>
      </div>
      {/* Drawn anew for each answer, so the marks of an earlier query go. */}
      <div className="pv-body" ref={body} key={data?.key}>
        {!data || stale ? <div className="pv-none muted">Loading…</div>
          : !data.msgs.length ? <div className="pv-none muted">No messages yet.</div>
          // As the chat draws them (Transcript.tsx): your messages and other sessions' in bubbles at the right, the agent's as text.
          : data.msgs.map((m) => (
            <div key={m.seq} data-seq={m.seq} className={`pv-msg${m.seq === data.hit ? ' pv-hit' : ''}`}>
              {m.who === 'agent'
                // The chat's own drawing of the agent's text, with its sections (<answer>, <details>, items).
                // live: no comments, reactions or highlights on it here; the preview is read-only (styles.css).
                ? <AssistantMessage sid={s.id} msg={`pv${m.seq}`} text={m.text} live />
                : <div className={`user-turn${m.who === 'session' ? ' other mail' : ''}`}>
                  {m.who === 'session' && <div className="mail-head">From <b>{m.from ?? 'a session'}</b></div>}
                  {/* Comments, reactions and answers fold into one line, as in the chat. */}
                  {!!m.replies?.length && <div className={`replies-sum${m.seq === data.hit && foundIn(m, q).length ? ' open' : ''}`}><ChevronIcon size={11} className="chevron" /> {repliesSummary(m.replies)}</div>}
                  {m.seq === data.hit && foundIn(m, q).map((p, i) => (
                    <div key={i} className={`user-part ${p.kind}`}>
                      <PartHead p={p} sid={s.id} />
                      <WithPastes text={p.text} render={renderText} sid={s.id} />
                    </div>
                  ))}
                  {m.text.trim() && <div className="user-part text"><WithPastes text={m.text} render={renderText} sid={s.id} /></div>}
                </div>}
            </div>
          ))}
      </div>
    </div>
  )
}
