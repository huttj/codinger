// Everything that waits for the user over all sessions, in one popup from the sidebar's foot: tool
// calls that wait for Allow or Deny, items marked critical, messages and reads held for your OK,
// sessions an agent asks to start. Red rows stop an agent now; amber rows wait for your OK while
// the agent goes on. Each row has its answer in place, so you need not open the session.

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Mail, OutMail, SessionMeta } from '../../../shared/types.ts'
import { api, globalId, labelOf, machineOf, select, useStore, workspaces, wsOf } from '../store.ts'
import { timeAgo } from '../util.ts'
import { useNow } from '../cache.ts'
import { Code } from './Transcript.tsx'
import { revealItem } from '../items.ts'
import { XIcon } from './Icons.tsx'

type Tone = 'red' | 'amber'
// What the popup reads of a start_session request (StartAsk in shared/types.ts, where it exists).
type StartAsk = { id: string; ts: number; title: string; prompt: string; started?: string; dropped?: boolean }
const startsOf = (s: SessionMeta): StartAsk[] => (s as SessionMeta & { starts?: StartAsk[] }).starts ?? []
type Row =
  | { kind: 'tool'; key: string; tone: Tone; s: SessionMeta; ts: number; p: NonNullable<SessionMeta['pendingPermissions']>[number] }
  | { kind: 'critical'; key: string; tone: Tone; s: SessionMeta; ts: number; item: { key: string; label: string } }
  | { kind: 'mail'; key: string; tone: Tone; s?: SessionMeta; to: SessionMeta; ts: number; x: Mail }
  | { kind: 'outbox'; key: string; tone: Tone; s: SessionMeta; ts: number; x: OutMail }
  | { kind: 'start'; key: string; tone: Tone; s: SessionMeta; ts: number; a: StartAsk }

// The rows, red first, then the oldest first.
export function blockersOf(sessions: SessionMeta[]): Row[] {
  const rows: Row[] = []
  const byId = new Map(sessions.map((s) => [s.id, s]))
  for (const s of sessions) {
    if (s.archived && !s.mail?.length) continue
    for (const p of s.pendingPermissions ?? []) rows.push({ kind: 'tool', key: `${s.id}/p/${p.requestId}`, tone: 'red', s, ts: p.ts, p })
    if (s.pendingCritical) for (const item of s.criticalItems ?? []) rows.push({ kind: 'critical', key: `${s.id}/c/${item.key}`, tone: 'red', s, ts: s.lastActivity, item })
    for (const x of s.mail ?? []) if (x.held) {
      const from = x.machine ? undefined : byId.get(x.from.includes('~') ? x.from : globalId(machineOf(s.id), x.from))
      rows.push({ kind: 'mail', key: `${s.id}/m/${x.id}`, tone: 'amber', s: from, to: s, ts: x.ts, x })
    }
    for (const x of s.outbox ?? []) rows.push({ kind: 'outbox', key: `${s.id}/o/${x.id}`, tone: 'amber', s, ts: x.ts, x })
    for (const a of startsOf(s)) if (!a.started && !a.dropped) rows.push({ kind: 'start', key: `${s.id}/s/${a.id}`, tone: 'amber', s, ts: a.ts, a })
  }
  return rows.sort((a, b) => ORDER.indexOf(groupOf(a)) - ORDER.indexOf(groupOf(b)) || a.ts - b.ts)
}

// The three groups, most urgent first. The tab, the section head, each card's icon and tint, and
// the badge use the same color and icon. weight: how much the group counts in the badge's color.
type Group = 'critical' | 'approvals' | 'held'
const ORDER: Group[] = ['critical', 'approvals', 'held']
const GROUP: Record<Group, { label: string; hint: string; color: string; weight: number; icon: (size: number) => React.ReactNode }> = {
  critical: { label: 'Critical', hint: 'the session stops until you answer', color: 'var(--bad)', weight: 3, icon: (n) => <TriangleAlertIcon size={n} /> },
  approvals: { label: 'Approvals', hint: 'a tool call waits, and its turn with it', color: 'var(--hot)', weight: 2, icon: (n) => <ShieldIcon size={n} /> },
  held: { label: 'Held', hint: 'waits for your OK; the agent goes on', color: 'var(--warn)', weight: 1, icon: (n) => <HourglassIcon size={n} /> },
}
const groupOf = (r: Row): Group => r.kind === 'tool' ? 'approvals' : r.kind === 'critical' ? 'critical' : 'held'

// The badge's color: the color of the group when only one group waits, else a mix of the groups'
// colors by their rows, each row counted by its group's weight (a critical row 3 times, a held one once).
export function badgeColor(rows: Row[]): string {
  const parts = ORDER.map((g) => [GROUP[g].color, rows.filter((r) => groupOf(r) === g).length * GROUP[g].weight] as const).filter(([, w]) => w > 0)
  if (!parts.length) return 'var(--muted)'
  let [color, weight] = parts.at(-1)!
  for (const [c, w] of parts.slice(0, -1).reverse()) {
    color = `color-mix(in oklch, ${c} ${Math.round(100 * w / (w + weight))}%, ${color})`
    weight += w
  }
  return color
}

// The button in the sidebar's foot, with its count, and the popup it opens.
export function BlockersButton() {
  const { sessions } = useStore()
  const rows = blockersOf(sessions)
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  // A pulse on the badge when a row comes that was not there before.
  const seen = useRef(new Set<string>())
  const [pulse, setPulse] = useState(0)
  useEffect(() => {
    const fresh = rows.some((r) => !seen.current.has(r.key))
    seen.current = new Set(rows.map((r) => r.key))
    if (fresh) setPulse((n) => n + 1)
  }, [rows.map((r) => r.key).join(' ')])
  return (
    <>
      <button ref={btn} className={`link side-blockers${open ? ' on' : ''}`} aria-label={`Waiting on you: ${rows.length}`} data-pid="blockers-button" onClick={() => setOpen(!open)}>
        <OctagonAlertIcon size={15} />
        {rows.length > 0 && <span key={pulse} className="blockers-badge" style={{ background: badgeColor(rows) }}>{rows.length}</span>}
      </button>
      {open && createPortal(<BlockersPopup rows={rows} anchor={btn.current} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

type Filter = 'all' | Group

function BlockersPopup({ rows, anchor, onClose }: { rows: Row[]; anchor: HTMLElement | null; onClose: () => void }) {
  const [filter, setFilter] = useState<Filter>('all')
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number; maxHeight: number; height?: number } | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      // 500px wide from the sidebar's left edge, and up to 2/3 of the window high. On a short
      // window (under 700px) it can use all the height above the button; on a phone it fills it.
      const side = anchor?.closest('.sidebar')?.getBoundingClientRect()
      const a = anchor?.getBoundingClientRect()
      const vw = window.innerWidth, vh = window.innerHeight
      const bottom = a ? vh - a.top + 6 : 48
      const room = vh - bottom - 6
      if (vw <= 720) return setPos({ left: 6, bottom, width: vw - 12, maxHeight: room, height: room })
      const left = (side?.left ?? 0) + 6
      setPos({ left, bottom, width: Math.min(500, vw - left - 6), maxHeight: vh < 700 ? room : Math.min(room, Math.round(vh * 2 / 3)) })
    }
    place()
    // A drag on the sidebar's edge can move the button while the popup is open.
    const side = anchor?.closest('.sidebar')
    const ro = side ? new ResizeObserver(place) : null
    if (side) ro!.observe(side)
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place); ro?.disconnect() }
  }, [anchor])
  useEffect(() => {
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor?.contains(t)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key) }
  }, [anchor, onClose])
  const shown = rows.filter((r) => filter === 'all' || groupOf(r) === filter)
  const stopped = new Set(rows.filter((r) => r.tone === 'red').map((r) => r.s!.id)).size
  const swarms = new Set(rows.flatMap((r) => r.tone === 'red' && r.s?.parentId && (r.s.parentWaits || r.kind === 'critical') ? [r.s.parentId] : [])).size
  // Open the session; for an item, scroll to it and flash it, as a click in the Issues tab does.
  const open = (id: string, item?: string) => { select(id); onClose(); if (item) revealWhenShown(item) }
  return (
    <div ref={box} className="blockers-pop" role="dialog" aria-label="Waiting on you" data-pid="blockers-popup"
      style={pos ? { left: pos.left, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight, height: pos.height } : { visibility: 'hidden' }}>
      <div className="blockers-head">
        <b>Waiting on you</b>
        <span className="muted">{[stopped && `${stopped} stopped`, rows.length > stopped && `${rows.length} in all`, swarms && `${swarms} ${swarms === 1 ? 'swarm' : 'swarms'} blocked`].filter(Boolean).join(' · ')}</span>
        <button className="link" aria-label="Close" onClick={onClose}><XIcon size={13} /></button>
      </div>
      <div className="seg blockers-seg" role="radiogroup" aria-label="Show" data-pid="blockers-filter">
        {(['all', ...ORDER] as Filter[]).map((f) => (
          <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'on' : ''} style={f === 'all' ? undefined : { '--tone': GROUP[f].color } as React.CSSProperties} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : <>{GROUP[f].icon(12)}{GROUP[f].label}</>}{(() => { const n = f === 'all' ? rows.length : rows.filter((r) => groupOf(r) === f).length; return n > 0 && <span className="n">{n}</span> })()}
          </button>
        ))}
      </div>
      <div className="blockers-body">
        {!shown.length && <div className="blockers-empty muted">No agent waits on you.</div>}
        {ORDER.map((g) => {
          const these = shown.filter((r) => groupOf(r) === g)
          return these.length > 0 && (
            <Fragment key={g}>
              <div className="blockers-grp" style={{ '--tone': GROUP[g].color } as React.CSSProperties}>{GROUP[g].icon(12)}<span>{GROUP[g].label}</span><span className="hint">{GROUP[g].hint}</span></div>
              {these.map((r) => <BlockerCard key={r.key} r={r} open={open} />)}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}

const reasonOf = (to: SessionMeta, x: Mail) =>
  x.reopens ? 'archived' : x.cross ? `in workspace ${workspaces().find((w) => w.id === wsOf(to))?.name ?? ''}` : x.cold ? 'its prompt cache expired' : 'many messages in a row'

function BlockerCard({ r, open }: { r: Row; open: (id: string, item?: string) => void }) {
  useNow()  // the age of the row grows
  const { sessions } = useStore()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [full, setFull] = useState(false)
  const go = async (path: string, body: unknown) => {
    setBusy(true)
    try { await api(path, 'POST', body) } finally { setBusy(false) }
  }
  const s = r.s
  // Its parent (a swarm's lead): it waits on this row when it sent the work that stopped here.
  const parent = r.tone === 'red' && s?.parentId ? sessions.find((x) => x.id === s.parentId && !x.archived) : undefined
  const held = r.kind === 'critical' ? (s?.mail ?? []).filter((m) => !m.held && !m.read).length : 0
  const g = GROUP[groupOf(r)]
  const name = s ? s.title : r.kind === 'mail' ? r.x.title : ''
  const where = s ? (machineOf(s.id) ? `${labelOf(machineOf(s.id))} · ` : '') + (s.cwd.split('/').filter(Boolean).at(-1) ?? '') : r.kind === 'mail' && r.x.machine ? r.x.machine.name : ''
  return (
    <div className="blocker" style={{ '--tone': g.color } as React.CSSProperties} data-pid={`blocker-${r.kind}`}>
      <div className="blocker-top">
        <span className="blocker-k">{g.icon(13)}</span>
        {s ? <a className="blocker-name" href={`?s=${s.id}`} onClick={(e) => { e.preventDefault(); open(s.id, r.kind === 'critical' ? r.item.key : undefined) }}>{name}</a> : <b className="blocker-name">{name}</b>}
        {where && <span className="muted blocker-where">{where}</span>}
        {s ? <a className="muted blocker-age" href={`?s=${s.id}`} onClick={(e) => { e.preventDefault(); open(s.id, r.kind === 'critical' ? r.item.key : undefined) }}>{timeAgo(r.ts)}</a> : <span className="muted blocker-age">{timeAgo(r.ts)}</span>}
      </div>
      {(parent || held > 0) && (
        <div className="blocker-wait">
          {parent && (s?.parentWaits || r.kind === 'critical' ? <span>{parent.title} waits on this</span> : <span className="muted">Child of {parent.title}</span>)}
          {held > 0 && <span className="muted">{parent ? '· ' : ''}{held} {held === 1 ? 'message waits' : 'messages wait'}</span>}
        </div>
      )}
      <div className="blocker-what">
        {r.kind === 'tool' && <>
          <div className="muted">{r.p.toolName} wants to run{r.p.description ? `: ${r.p.description}` : ''}</div>
          <div className={`blocker-code${full ? ' full' : ''}`} onClick={() => setFull(!full)}>
            {r.p.toolName === 'Bash' ? <Code code={r.p.detail} lang="bash" /> : <pre>{r.p.detail}</pre>}
          </div>
        </>}
        {r.kind === 'critical' && <div className="blocker-title">{r.item.label}</div>}
        {r.kind === 'mail' && <>
          <div className="muted">{r.x.read ? `Wants to read ${r.to.title}` : `${r.x.idle ? 'Idle note' : 'Message'} to ${r.to.title}`} ({reasonOf(r.to, r.x)})</div>
          <div className={`blocker-text${full ? ' full' : ''}`} onClick={() => setFull(!full)}>{r.x.text}</div>
        </>}
        {r.kind === 'outbox' && <>
          <div className="muted">Message to {r.x.toTitle ?? r.x.to} (on {labelOf(r.x.to.slice(0, r.x.to.indexOf('~')))}, which does not let this machine write there)</div>
          <div className={`blocker-text${full ? ' full' : ''}`} onClick={() => setFull(!full)}>{r.x.text}</div>
        </>}
        {r.kind === 'start' && <>
          <div className="muted">Wants to start “{r.a.title}”</div>
          <div className={`blocker-text${full ? ' full' : ''}`} onClick={() => setFull(!full)}>{r.a.prompt}</div>
        </>}
      </div>
      <div className="perm-actions blocker-act">
        {r.kind === 'tool' && <>
          <input placeholder="Reason" aria-label="Reason" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go(`/api/sessions/${r.s.id}/permission`, { requestId: r.p.requestId, decision: 'deny', message: text }) }} />
          <button className="danger" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/permission`, { requestId: r.p.requestId, decision: 'deny', message: text })}>Deny</button>
          <button className="primary" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/permission`, { requestId: r.p.requestId, decision: 'allow', message: text })}>Allow</button>
        </>}
        {r.kind === 'critical' && <>
          <input placeholder="Your comment" aria-label="Comment" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) void comment(r, text, go) }} />
          <button className="primary" disabled={busy || !text.trim()} onClick={() => comment(r, text, go)}>Send</button>
        </>}
        {r.kind === 'mail' && <>
          {!r.x.idle && <input placeholder="Note to the sender" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />}
          <button className="danger" disabled={busy} onClick={() => go(`/api/sessions/${r.to.id}/mail/${r.x.id}`, { send: false, note: text })}>{r.x.read ? 'Deny' : 'Do not send'}</button>
          <button className="primary" disabled={busy} onClick={() => go(`/api/sessions/${r.to.id}/mail/${r.x.id}`, { send: true, note: text })}>{r.x.read ? 'Allow' : 'Send'}</button>
        </>}
        {r.kind === 'outbox' && <>
          <input placeholder="Note to the sender" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="danger" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/outbox/${r.x.id}`, { choice: 'no', note: text })}>Do not send</button>
          <button className="primary" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/outbox/${r.x.id}`, { choice: 'once', note: text })}>Allow once</button>
        </>}
        {r.kind === 'start' && <>
          <input placeholder="Note to the sender" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="danger" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/start/${r.a.id}`, { start: false, note: text })}>Do not start</button>
          <button className="primary" disabled={busy} onClick={() => go(`/api/sessions/${r.s.id}/start/${r.a.id}`, { start: true, note: text })}>Start</button>
        </>}
      </div>
    </div>
  )
}

// The transcript of a session renders after select(): wait for the item (up to 5 s), then reveal it.
function revealWhenShown(key: string) {
  const until = Date.now() + 5000
  const look = () => {
    if (document.querySelector(`[data-item="${CSS.escape(key)}"]`)) setTimeout(() => revealItem(key), 50)
    else if (Date.now() < until) requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}

// A comment on a critical item, sent as the user's message in its session: a note on the item's
// title, as a comment in the transcript sends it. The server needs it to let the message go.
function comment(r: Extract<Row, { kind: 'critical' }>, text: string, go: (path: string, body: unknown) => Promise<void>) {
  const msg = r.item.key.slice(0, r.item.key.indexOf(':'))
  return go(`/api/sessions/${r.s.id}/send`, { parts: [{ kind: 'note', text: text.trim(), quote: r.item.label, itemKey: r.item.key, anchor: { msg, pieces: [{ block: 0, quotes: [r.item.label], nths: [1] }] } }] })
}

// Lucide icons (shared/lucide.json, ISC), on their own 24px grid.
type P = { size?: number }
const Lucide = ({ size = 14, children }: P & { children: React.ReactNode }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
)
const OctagonAlertIcon = (p: P) => <Lucide {...p}><path d="M12 16h.01" /><path d="M12 8v4" /><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z" /></Lucide>
const ShieldIcon = (p: P) => <Lucide {...p}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></Lucide>
const TriangleAlertIcon = (p: P) => <Lucide {...p}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></Lucide>
const HourglassIcon = (p: P) => <Lucide {...p}><path d="M5 22h14" /><path d="M5 2h14" /><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" /><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" /></Lucide>
