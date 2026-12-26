// A chat beside an artifact (the Artifacts page and the tab with only the artifact): a real Codinger
// session in a small panel at the right of the page, or at its left (drag its head to the other side). The user starts a new session in
// the folder of the session that made the artifact (madeIn; the artifact's own folder only when that is
// not known), or picks an earlier one: a session that changed the artifact or that ran in its folder.
// The panel shows the session's own Transcript and Composer (SessionView.tsx).
// Beside an app (AppChat), it is always the session that opened the app.

import { useEffect, useRef, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts.ts'
import type { Part, SessionMeta } from '../../../shared/types.ts'
import { anchorOn, newThingWs, api, changed, composerKey, composerOf, currentWorkspace, draftsOf, globalId, hasContent, labelOf, loadEvents, machineOf, select, setComposer, state, useKey, useStore, workspaces, wsOf, type ArtDraft } from '../store.ts'
import { WsIcon } from './WorkspaceIcons.tsx'
import { iconOf } from './Workspaces.tsx'
import { fatigue, kTokens, timeAgo } from '../util.ts'
import { usd } from '../cache.ts'
import { effectiveRate, useCosts } from './CostPanel.tsx'
import { CommentIcon, PlusIcon, SendIcon, XIcon } from './Icons.tsx'
import { critterUrl } from '../critterIcon.tsx'
import { Composer } from './SessionView.tsx'
import { RichInput } from './Inputs.tsx'
import { Transcript } from './Transcript.tsx'
import { Picker } from './Artifacts.tsx'
import { Splitter, useWidth } from './Splitter.tsx'
import { chatLeft, folderOf, newChatKey, setChatLeft } from './ChatButton.tsx'
import { appWindow, artifactWindow, newTab, sessionUrl } from '../url.ts'
import { isReaction } from '../emoji.ts'
import { dragToSide } from '../sideDrag.ts'

// The sessions that changed the artifact or ran in its folder (or a folder in it), newest first.
// why: what each one did to it.
export function relatedSessions(a: Artifact, sessions: SessionMeta[]): { s: SessionMeta; why: string }[] {
  const dir = folderOf(a), machine = machineOf(a.name)
  const versions = new Map<string, number[]>()
  for (const e of a.edits) {
    const id = e.sid
    const vs = versions.get(id) ?? []
    if (e.v != null && !e.show && !vs.includes(e.v)) vs.push(e.v)
    versions.set(id, vs)
  }
  return sessions
    .filter((s) => s.kind === 'worker' && (versions.has(s.id) || (!!dir && machineOf(s.id) === machine && (s.cwd === dir || s.cwd.startsWith(dir + '/')))))
    .sort((x, y) => y.lastActivity - x.lastActivity)
    .map((s) => {
      const vs = versions.get(s.id)
      const why = vs?.length ? `made ${vs.length === 1 ? `v${vs[0]}` : `v${vs[0]}–v${vs.at(-1)}`}` : vs ? 'showed it' : 'ran in its folder'
      return { s, why }
    })
}

// The folder of the session that made the artifact, so that a new session reads the same CLAUDE.md files
// as it did. The artifact folder (~/.codinger/artifacts/<name>) has none of them. Unknown when no
// session of this machine wrote it (written before Codinger kept a record of it, by Claude Code
// outside Codinger, or on another machine) or when that session is gone: then the oldest session
// that changed it, if any.
export function madeIn(a: Artifact, sessions: SessionMeta[]): string | undefined {
  for (const t of [...(a.created ? [a.created] : []), ...a.edits]) {
    const s = sessions.find((x) => x.id === t.sid)
    if (s?.cwd) return s.cwd
  }
}


// v: the version on view, which a new session's first message names.
// sid, pick: the session on view (ChatButton.tsx: useChatSession).
// commenting: comment mode in the page, whose comments go to that session (before it starts, with the first message).
// commentButton: false where the page around has its own Comment button.
type Props = { a: Artifact; v?: number; sid: string; pick(id: string): void; commenting: boolean; setCommenting(on: boolean): void; commentButton?: boolean; versions?: React.ReactNode; onClose(): void }
export function ArtifactChat({ a, v, sid, pick, commenting, setCommenting, commentButton = true, versions, onClose }: Props) {
  const st = useStore()
  const related = relatedSessions(a, st.sessions)
  // A session of another workspace names its workspace.
  const cur = currentWorkspace().id
  const elsewhere = (s: SessionMeta) => { const w = wsOf(s); return w === cur ? undefined : workspaces().find((x) => x.id === w) }
  const m = sid ? st.sessions.find((s) => s.id === sid) : undefined
  useEffect(() => { if (m) void loadEvents(m.id) }, [m?.id])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const dir = folderOf(a)
  const made = madeIn(a, st.sessions)
  // The folder of a new session: where the artifact was made (the folder is the artifact's place
  // of work), else its own folder. There is no choice of folder.
  const home = made || dir
  // The first message of a new session: the session starts when it goes, and the message names the artifact.
  // It is in the composer of newChatKey, so a page's prolifica.chat(text) can put text in it (ArtifactNotes.tsx).
  // The field is the session composer's RichInput, so a long paste becomes a pill and images and files go in the same way.
  useKey(composerKey(newChatKey(a.name)))
  const { text, images } = composerOf(newChatKey(a.name))
  const setText = (t: string) => setComposer(newChatKey(a.name), { text: t })
  // Comments on the page made before the session starts: they go with the first message.
  const early = draftsOf(newChatKey(a.name)).filter((d): d is ArtDraft => d.kind === 'artifact' && hasContent(d))
  // Counted as the session composer's queue row counts them (SessionView.tsx: Composer).
  const reactions = early.filter((d) => isReaction(d.text) && !d.images.length).length
  const notes = early.length - reactions
  const start = async () => {
    if ((!text.trim() && !images.length && !early.length) || busy || !dir || !home) return
    setBusy(true); setErr(null)
    try {
      const meta = await api<SessionMeta>('/api/sessions', 'POST', { cwd: home, title: a.title, workspace: newThingWs(a.workspaces?.[0]) }, machineOf(a.name))
      const id = globalId(machineOf(a.name), meta.id)
      const ver = v != null && v !== a.latest ? `, version ${v}` : ''
      const notes: Part[] = early.map((d) => ({ kind: 'artifact', text: d.text, quote: d.quote, anchor: anchorOn(id, d.anchor), images: d.images }))
      await api(`/api/sessions/${id}/send`, 'POST', { parts: [...notes, { kind: 'text', text: `About the artifact “${a.title}” (\`${dir}\`${ver})${text.trim() ? `:\n\n${text}` : '.'}`, images }] })
      state.drafts[newChatKey(a.name)] = []
      changed()
      setComposer(newChatKey(a.name), { text: '', images: [] })
      pick(id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      state.error = null
    } finally { setBusy(false) }
  }
  const choices = [
    { value: '', label: 'New session', icon: <PlusIcon size={13} />, sep: true },
    ...related.map(({ s, why }) => ({ value: s.id, label: s.title, sub: [why, timeAgo(s.lastActivity), s.archived && 'archived', elsewhere(s)?.name].filter(Boolean).join(' · ') })),
  ]
  return (
    <ChatPanel onClose={onClose} head={<>
        <Picker label={m ? 'Session' : 'New session'} className="artifact-chat-picker" value={m ? m.id : ''} choices={choices} onPick={pick} />
        {m && <SessionLink m={m} />}
        {m ? <ChatContext m={m} /> : <span className="chat-ctx-slot" />}
        {commentButton && <button className={`icon-btn${commenting ? ' on' : ''}`} aria-pressed={commenting} data-tip={commenting ? 'Stop commenting (tap Option)' : 'Comment on what you click in the page (tap Option)'} aria-label="Comment on the page" onClick={() => setCommenting(!commenting)}><CommentIcon size={14} /></button>}
        {versions}
      </>}>
      {m
        ? <div className="artifact-chat-session session">
          <Transcript sid={m.id} />
          <Composer m={m} />
        </div>
        : <div className="artifact-chat-start">
        <div className="artifact-chat-new">
          {/* A send clears all of it: the session shows in its place. */}
          {!busy && <p>A new session starts in {home === made ? <>the folder where “{a.title}” was made</> : home === dir ? <>the folder of “{a.title}”</> : 'this folder'}. It reads the CLAUDE.md files of that folder.</p>}
          {err && <p className="err small">{err}</p>}
          {related.length > 0 && !busy && <>
            <h3>Earlier sessions</h3>
            <ul>{related.map(({ s, why }) => (
              <li key={s.id}><button onClick={() => pick(s.id)}>
                <span className="artifact-chat-title">{s.title}</span>
                <span className="muted small">{[why, timeAgo(s.lastActivity), s.archived && 'archived'].filter(Boolean).join(' · ')}
                  {(() => { const w = elsewhere(s); return w && <span className="ws-tag"><WsIcon name={iconOf(w)} size={11} />{w.name}</span> })()}</span>
              </button></li>
            ))}</ul>
          </>}
        </div>
        {/* The same field and Send button as the session composer (SessionView.tsx): Enter makes a new line and ⌘/Ctrl+Enter sends. */}
        <div className="composer artifact-chat-first">
          {/* What goes with the first message, as the queue row above a session's composer shows it. */}
          {early.length > 0 && (
            <div className="queue">
              {notes > 0 && <span className="chip static">{notes} {notes === 1 ? 'comment' : 'comments'}</span>}
              {reactions > 0 && <span className="chip static">{reactions} {reactions === 1 ? 'reaction' : 'reactions'}</span>}
            </div>
          )}
          <div className="composer-row">
            <RichInput value={text} onChange={setText} images={images} onImages={(imgs) => setComposer(newChatKey(a.name), { images: imgs })}
              placeholder="Message a new session" autoFocus={!matchMedia('(pointer: coarse)').matches}
              onSubmit={() => void start()} minRows={1} uploadDir={home} machine={machineOf(a.name)} />
            <button className="primary send" disabled={busy || (!text.trim() && !images.length && !early.length) || !dir || !home} onClick={() => void start()} aria-label="Send">
              {busy ? 'Starting…' : <><SendIcon className="send-icon" size={15} /><span className="not-narrow">Send</span></>}
            </button>
          </div>
        </div>
        </div>}
    </ChatPanel>
  )
}

// The chat beside an app (the Artifacts page, and the tab with only the app): the session that opened the app.
export function AppChat({ m, onClose }: { m: SessionMeta; onClose(): void }) {
  useEffect(() => { void loadEvents(m.id) }, [m.id])
  return (
    <ChatPanel onClose={onClose} head={<>
      <span className="artifact-chat-name">{m.title}</span>
      <SessionLink m={m} />
      <ChatContext m={m} />
    </>}>
      <div className="artifact-chat-session session">
        <Transcript sid={m.id} />
        {m.readOnly ? <p className="muted read-only-note">You can read this session. {labelOf(machineOf(m.id))} does not let you use it.</p> : <Composer m={m} />}
      </div>
    </ChatPanel>
  )
}

// The panel of a chat, with its splitter. head: what its head shows before the Close button.
function ChatPanel({ head, onClose, children }: { head: React.ReactNode; onClose(): void; children: React.ReactNode }) {
  const [w, setW] = useWidth('artifactChat', 380)
  const left = chatLeft()
  // A drag on the head moves the chat to the other side (sideDrag.ts).
  const aside = useRef<HTMLElement>(null)
  const grab = (e: React.PointerEvent<HTMLDivElement>) => {
    const body = aside.current?.parentElement
    dragToSide(e, { col: aside.current, other: body?.querySelector<HTMLElement>(':scope > .artifact-stage') ?? null, split: body?.querySelector<HTMLElement>(':scope > .splitter'), right: !left, swap: () => setChatLeft(!left) })
  }
  return <>
    {/* A click on the splitter closes the chat, as on the sidebar's; the chat button shows it again. */}
    <Splitter width={w} setWidth={setW} min={300} max={900} initial={380} reverse={!left} tip="Drag to resize · click to close" onClick={onClose} />
    <aside ref={aside} className={`artifact-chat${left ? ' left' : ''}`} style={{ width: w }} data-pid="artifact-chat">
      <div className="artifact-chat-head" onPointerDown={grab}>
        {head}
        <button className="icon-btn" data-tip="Close the chat" aria-label="Close the chat" onClick={onClose}><XIcon size={13} /></button>
      </div>
      {children}
    </aside>
  </>
}

// The link (the session's critter, as on a session link in a message) shows the session in this
// tab: here without a load, in the tab with only the artifact or the app as a new page. Cmd+click, Ctrl+click
// and a middle click open a new tab, as on any link.
function SessionLink({ m }: { m: SessionMeta }) {
  const go = (e: React.MouseEvent) => {
    if (artifactWindow || appWindow || newTab(e) || e.shiftKey || e.altKey) return
    e.preventDefault()
    select(m.id)
  }
  return <a className="icon-btn" href={sessionUrl(m.id, m)} data-pid="chat-open-session" data-tip="Show the session in this tab" aria-label="Show the session in this tab" onClick={go}><img className="chat-go-critter" src={critterUrl(m.look)} width={18} height={18} alt="" /></a>
}

// How full the context of the chat's session is: a small bar in the middle of the head, with a
// number under it. A click on it shows the next number: the tokens in context, what the session
// cost (at API prices, and to you at your effective rate of the last 7 days), or the percent of
// the context. No tooltip: the user asked for none. The choice is for this view only. The slot takes the room between the two ends of
// the head; where the number does not fit, the percent shows, and with too little room, nothing.
// The colours are those of ContextGauge (SessionView.tsx).
type CtxShow = 'tokens' | 'usd' | 'pct'
const CTX_NEXT: Record<CtxShow, CtxShow> = { tokens: 'usd', usd: 'pct', pct: 'tokens' }
const CTX_KEY = 'codinger.chatContextShows'
const CTX_PCT = 36
function ChatContext({ m }: { m: SessionMeta }) {
  const slot = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [show, setShow] = useState<CtxShow>(() => { const v = localStorage.getItem(CTX_KEY); return v === 'usd' || v === 'pct' ? v : 'tokens' })
  const next = () => { const v = CTX_NEXT[show]; localStorage.setItem(CTX_KEY, v); setShow(v) }
  useEffect(() => {
    const el = slot.current
    if (!el) return
    const ro = new ResizeObserver(() => setRoom(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // The effective rate is for a Claude plan: another agent's plan has no price here.
  const rate = effectiveRate(useCosts())
  const used = m.context.used
  const window = Math.max(m.context.window, used)
  const pct = Math.min(100, (used / (window || 1)) * 100)
  const f = fatigue(used, window)
  const color = f < 0.35 ? 'var(--ok)' : f < 0.6 ? 'var(--warn)' : f < 0.85 ? 'var(--hot)' : 'var(--bad)'
  const api = m.spend?.usd ?? 0
  const yours = rate != null && !m.provider ? api * rate : null
  const long = show === 'tokens' ? `${kTokens(used)} / ${kTokens(window)}` : show === 'usd' ? (yours != null ? `${usd(api)} · ${usd(yours)}` : usd(api)) : null
  const short = `${Math.round(pct)}%`
  // About 6px a character at this size, and a margin.
  const text = long && room >= long.length * 6 + 8 ? long : room >= CTX_PCT ? short : null
  return (
    <div ref={slot} className="chat-ctx-slot">
      {used > 0 && text && (
        <button className={`chat-ctx${text === short ? ' pct' : ''}`} data-pid="chat-context" onClick={next}>
          <span className="chat-ctx-bar"><span style={{ width: `${Math.max(pct, 2)}%`, background: color }} /></span>
          <span>{text}</span>
        </button>
      )}
    </div>
  )
}
