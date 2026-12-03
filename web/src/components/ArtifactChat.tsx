// A chat beside an artifact (the Artifacts page and the tab with only the artifact): a real Codinger
// session in a small panel at the right of the page, or at its left. The user starts a new session, by
// default in the folder of the session that made the artifact (madeIn), or picks an earlier one: a
// session that changed the artifact or that ran in its folder.
// The panel shows the session's own Transcript and Composer (SessionView.tsx).

import { useEffect, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts.ts'
import type { Part, SessionMeta } from '../../../shared/types.ts'
import { api, changed, composerOf, currentWorkspace, draftsOf, hasContent, here, loadEvents, select, setComposer, state, useStore, workspaces, wsOf, type ArtDraft } from '../store.ts'
import { WsIcon } from './WorkspaceIcons.tsx'
import { iconOf } from './Workspaces.tsx'
import { timeAgo } from '../util.ts'
import { CommentIcon, OpenIcon, PanelIcon, PlusIcon, SendIcon, SideListIcon, XIcon } from './Icons.tsx'
import { Composer } from './SessionView.tsx'
import { RichInput } from './Inputs.tsx'
import { Transcript } from './Transcript.tsx'
import { Picker } from './Artifacts.tsx'
import { Splitter, useWidth } from './Splitter.tsx'
import { chatLeft, folderOf, newChatKey, setChatLeft } from './ChatButton.tsx'
import { DirPicker, shortPath } from './DirPicker.tsx'
import { artifactWindow } from '../url.ts'

// The sessions that changed the artifact or ran in its folder (or a folder in it), newest first.
// why: what each one did to it.
export function relatedSessions(a: Artifact, sessions: SessionMeta[]): { s: SessionMeta; why: string }[] {
  const dir = folderOf(a)
  const versions = new Map<string, number[]>()
  for (const e of a.edits) {
    const id = here(e.sid)
    const vs = versions.get(id) ?? []
    if (e.v != null && !e.show && !vs.includes(e.v)) vs.push(e.v)
    versions.set(id, vs)
  }
  return sessions
    .filter((s) => s.kind === 'worker' && (versions.has(s.id) || (!!dir && (s.cwd === dir || s.cwd.startsWith(dir + '/')))))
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
    const s = sessions.find((x) => x.id === here(t.sid))
    if (s?.cwd) return s.cwd
  }
}

const lastDir = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p

// v: the version on view, which a new session's first message names.
// sid, pick: the session on view (ChatButton.tsx: useChatSession).
// commenting: comment mode in the page, whose comments go to that session (before it starts, with the first message).
// commentButton: false where the page around has its own Comment button.
type Props = { a: Artifact; v?: number; sid: string; pick(id: string): void; commenting: boolean; setCommenting(on: boolean): void; commentButton?: boolean; onClose(): void }
export function ArtifactChat({ a, v, sid, pick, commenting, setCommenting, commentButton = true, onClose }: Props) {
  const st = useStore()
  const related = relatedSessions(a, st.sessions)
  // A session of another workspace names its workspace.
  const cur = currentWorkspace().id
  const elsewhere = (s: SessionMeta) => { const w = wsOf(s); return w === cur ? undefined : workspaces().find((x) => x.id === w) }
  const m = sid ? st.sessions.find((s) => s.id === sid) : undefined
  useEffect(() => { if (m) void loadEvents(m.id) }, [m?.id])
  const [w, setW] = useWidth('artifactChat', 380)
  const left = chatLeft()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const dir = folderOf(a)
  const made = madeIn(a, st.sessions)
  // The folder of a new session: where the artifact was made, else its own folder. The menu and
  // the field in the panel change it.
  const [cwd, setCwd] = useState('')
  const home = cwd || made || dir
  // The folders the menu offers: where it was made, its own folder, and where the earlier sessions ran.
  const dirs = [...new Set([made, dir, ...related.map(({ s }) => s.cwd)].filter((x): x is string => !!x))]
  // The first message of a new session: the session starts when it goes, and the message names the artifact.
  // It is in the composer of newChatKey, so a page's prolifica.chat(text) can put text in it (ArtifactNotes.tsx).
  // The field is the session composer's RichInput, so a long paste becomes a pill and images and files go in the same way.
  const { text, images } = composerOf(newChatKey(a.name))
  const setText = (t: string) => setComposer(newChatKey(a.name), { text: t })
  // Comments on the page made before the session starts: they go with the first message.
  const early = draftsOf(newChatKey(a.name)).filter((d): d is ArtDraft => d.kind === 'artifact' && hasContent(d))
  const start = async () => {
    if ((!text.trim() && !images.length && !early.length) || busy || !dir || !home) return
    setBusy(true); setErr(null)
    try {
      const meta = await api<SessionMeta>('/api/sessions', 'POST', { cwd: home, title: a.title, workspace: currentWorkspace().id })
      const id = here(meta.id)
      const ver = v != null && v !== a.latest ? `, version ${v}` : ''
      const notes: Part[] = early.map((d) => ({ kind: 'artifact', text: d.text, quote: d.quote, anchor: d.anchor, images: d.images }))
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
    ...dirs.map((d) => ({ value: `new:${d}`, label: `New session in ${lastDir(d)}`, short: 'New session',
      sub: [d === made && 'where it was made', d === dir && 'its own folder', shortPath(d)].filter(Boolean).join(' · ') })),
    ...related.map(({ s, why }) => ({ value: s.id, label: s.title, sub: [why, timeAgo(s.lastActivity), s.archived && 'archived', elsewhere(s)?.name].filter(Boolean).join(' · ') })),
  ]
  return <>
    <Splitter width={w} setWidth={setW} min={300} max={900} initial={380} reverse={!left} />
    <aside className={`artifact-chat${left ? ' left' : ''}`} style={{ width: w }} data-pid="artifact-chat">
      <div className="artifact-chat-head">
        <Picker label="Session" className="artifact-chat-picker" value={m ? m.id : `new:${home}`} choices={choices}
          onPick={(v) => { if (v.startsWith('new:')) { setCwd(v.slice(4)); pick('') } else pick(v) }} />
        <span className="grow" />
        {commentButton && <button className={`icon-btn${commenting ? ' on' : ''}`} aria-pressed={commenting} data-tip={commenting ? 'Stop commenting (tap Option)' : 'Comment on what you click in the page (tap Option)'} aria-label="Comment on the page" onClick={() => setCommenting(!commenting)}><CommentIcon size={14} /></button>}
        {m && <button className="icon-btn" data-tip="New session" aria-label="New session" onClick={() => pick('')}><PlusIcon size={14} /></button>}
        {m && <button className="icon-btn" data-tip="Open the session" aria-label="Open the session" onClick={() => artifactWindow ? window.open(`${location.pathname}?s=${encodeURIComponent(m.id)}`, '_blank') : select(m.id)}><OpenIcon size={14} /></button>}
        <button className="icon-btn artifact-chat-side" data-tip={left ? 'Move the chat to the right' : 'Move the chat to the left'} aria-label={left ? 'Move the chat to the right' : 'Move the chat to the left'} onClick={() => setChatLeft(!left)}>{left ? <PanelIcon size={14} /> : <SideListIcon size={14} />}</button>
        <button className="icon-btn" data-tip="Close the chat" aria-label="Close the chat" onClick={onClose}><XIcon size={13} /></button>
      </div>
      {m
        ? <div className="artifact-chat-session session">
          <Transcript sid={m.id} />
          <Composer m={m} />
        </div>
        : <div className="artifact-chat-start">
        <div className="artifact-chat-new">
          {/* A send clears all of it: the session shows in its place. */}
          {!busy && <p>A new session starts in {home === made ? <>the folder where “{a.title}” was made</> : home === dir ? <>the folder of “{a.title}”</> : 'this folder'}. It reads the CLAUDE.md files of that folder.</p>}
          {!busy && <div className="artifact-chat-dir"><DirPicker value={home} onChange={setCwd} /></div>}
          {!busy && early.length > 0 && <p className="small">{early.length === 1 ? 'Your comment on the page goes' : `Your ${early.length} comments on the page go`} with your first message.</p>}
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
          <div className="composer-row">
            <RichInput value={text} onChange={setText} images={images} onImages={(imgs) => setComposer(newChatKey(a.name), { images: imgs })}
              placeholder="Message a new session" autoFocus={!matchMedia('(pointer: coarse)').matches}
              onSubmit={() => void start()} minRows={1} uploadDir={home} />
            <button className="primary send" disabled={busy || (!text.trim() && !images.length && !early.length) || !dir || !home} onClick={() => void start()} aria-label="Send">
              {busy ? 'Starting…' : <><SendIcon className="send-icon" size={15} /><span className="not-narrow">Send</span></>}
            </button>
          </div>
        </div>
        </div>}
    </aside>
  </>
}
