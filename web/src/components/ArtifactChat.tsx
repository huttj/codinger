// A chat beside an artifact (the preview pane and the Artifacts page): a real Codinger session in a
// small panel at the right of the page. The user starts a new session in the artifact's folder, or
// picks an earlier one: a session that changed the artifact or that ran in its folder.
// The panel shows the session's own Transcript and Composer (SessionView.tsx).

import { useEffect, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts.ts'
import type { SessionMeta } from '../../../shared/types.ts'
import { api, currentWorkspace, here, loadEvents, select, setComposer, state, useStore } from '../store.ts'
import { timeAgo } from '../util.ts'
import { OpenIcon, PlusIcon, XIcon } from './Icons.tsx'
import { Composer } from './SessionView.tsx'
import { Transcript } from './Transcript.tsx'
import { Picker } from './Artifacts.tsx'
import { Splitter, useWidth } from './Splitter.tsx'
import { chatKey, folderOf } from './ChatButton.tsx'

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

// v: the version on view, which a new session's first message names.
export function ArtifactChat({ a, v, onClose }: { a: Artifact; v?: number; onClose(): void }) {
  const st = useStore()
  const related = relatedSessions(a, st.sessions)
  const [sid, setSid] = useState<string>(() => localStorage.getItem(chatKey(a.name)) ?? '')
  useEffect(() => setSid(localStorage.getItem(chatKey(a.name)) ?? ''), [a.name])
  const pick = (id: string) => { setSid(id); if (id) localStorage.setItem(chatKey(a.name), id); else localStorage.removeItem(chatKey(a.name)) }
  const m = sid ? st.sessions.find((s) => s.id === sid) : undefined
  useEffect(() => { if (m) void loadEvents(m.id) }, [m?.id])
  const [w, setW] = useWidth('artifactChat', 380)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const dir = folderOf(a)
  const start = async () => {
    setBusy(true); setErr(null)
    try {
      const meta = await api<SessionMeta>('/api/sessions', 'POST', { cwd: dir, title: a.title, workspace: currentWorkspace().id })
      const id = here(meta.id)
      const ver = v != null && v !== a.latest ? `, version ${v}` : ''
      setComposer(id, { text: `About the artifact “${a.title}” (\`${dir}\`${ver}): ` })
      pick(id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      state.error = null
    } finally { setBusy(false) }
  }
  const choices = [
    { value: '', label: 'New session', sub: 'In the folder of the artifact' },
    ...related.map(({ s, why }) => ({ value: s.id, label: s.title, sub: [why, timeAgo(s.lastActivity), s.archived && 'archived'].filter(Boolean).join(' · ') })),
  ]
  return <>
    <Splitter width={w} setWidth={setW} min={300} max={900} initial={380} reverse />
    <aside className="artifact-chat" style={{ width: w }} data-pid="artifact-chat">
      <div className="artifact-chat-head">
        <Picker label="Session" className="artifact-chat-picker" value={m ? m.id : ''} choices={choices} onPick={pick} />
        <span className="grow" />
        {m && <button className="icon-btn" data-tip="New session" aria-label="New session" onClick={() => pick('')}><PlusIcon size={14} /></button>}
        {m && <button className="icon-btn" data-tip="Open the session" aria-label="Open the session" onClick={() => select(m.id)}><OpenIcon size={14} /></button>}
        <button className="icon-btn" data-tip="Close the chat" aria-label="Close the chat" onClick={onClose}><XIcon size={13} /></button>
      </div>
      {m
        ? <div className="artifact-chat-session session">
          <Transcript sid={m.id} />
          <Composer m={m} />
        </div>
        : <div className="artifact-chat-new">
          <p>A new session starts in the folder of “{a.title}”. Its first message names the artifact.</p>
          {dir && <p className="muted small mono">{dir}</p>}
          <button className="primary" disabled={busy || !dir} onClick={() => void start()}>{busy ? 'Starting…' : 'Start a session'}</button>
          {err && <p className="err small">{err}</p>}
          {related.length > 0 && <>
            <h3>Earlier sessions</h3>
            <ul>{related.map(({ s, why }) => (
              <li key={s.id}><button onClick={() => pick(s.id)}>
                <span className="artifact-chat-title">{s.title}</span>
                <span className="muted small">{[why, timeAgo(s.lastActivity), s.archived && 'archived'].filter(Boolean).join(' · ')}</span>
              </button></li>
            ))}</ul>
          </>}
        </div>}
    </aside>
  </>
}
