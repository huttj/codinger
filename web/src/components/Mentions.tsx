// The @ menu of a text field (Inputs.tsx): an @ at the start of a word lists the sessions, and
// what you type after it, spaces too, narrows the list (each word by name or folder, or an id). Up
// and down mark one, Enter or Tab puts "[<its name>](session:<its id>)" in the text (an old message
// can have "@<its id>", which shows the same), and Escape or the right arrow
// closes the menu; it closes by itself when nothing matches. The field shows the id as a pill
// with the session's critter and name (mdlive.ts: mention). The sessions are those of the field's
// machine, and, while the sidebar shows remote sessions (the Remote switch), those of your other
// machines, with a cloud: their link has the id "<machine>~<id>", which an agent can send messages
// to (server/remotemail.ts). The chat beside an app or an artifact has its own switch (ChatRemote). Archived ones come last.

import { createContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionMeta } from '../../../shared/types.ts'
import { currentMachine, idOn, LOCAL, labelOf, localId, machineOf, machineShown, state } from '../store.ts'
import { CloudIcon } from './Icons.tsx'
import { fatigue, timeAgo, visibleBox } from '../util.ts'
import { Mascot } from './Mascot.tsx'
import { baseName } from './FileView.tsx'

const MAX = 8

// Whether the fields of a chat list the sessions of other machines: the cloud in the head of the chat beside an
// app or an artifact (ArtifactChat.tsx). undefined: elsewhere, where the Remote switch of the sidebar decides.
export const ChatRemote = createContext<boolean | undefined>(undefined)

// What the menu puts in the text for a session, for a field on `machine`. Brackets in the name would end the link text.
export const mentionText = (s: SessionMeta, machine = currentMachine()) => `[${s.title.replace(/\[/g, '(').replace(/\]/g, ')').trim() || localId(s.id)}](session:${idOn(machine, s.id)})`

// The sessions for what follows the @: a name that starts with it, then a word in the name that
// does, then a name or folder that has it, then an id that starts with it. The most recent first in each.
export function mentionMatches(q: string, machine = currentMachine(), remote?: boolean): SessionMeta[] {
  // Sessions on the field's machine first, then the other machines' ones that take a message at
  // once, then those where it waits for the user's OK (this machine may only read there: readOnly).
  // A field of a session on another machine lists all machines, also while the workspace hides remote sessions.
  // remote: the choice of the chat (ChatRemote), which goes first.
  const shown = (m: string) => m === machine || (remote ?? (machine !== LOCAL || machineShown(m)))
  const away = (s: SessionMeta) => machineOf(s.id) === machine ? 0 : s.readOnly ? 2 : 1
  const all = state.sessions.filter((s) => s.kind === 'worker' && shown(machineOf(s.id)) && (machineOf(s.id) === machine || !s.archived))
    .sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || away(a) - away(b) || b.lastActivity - a.lastActivity)
  const w = q.toLowerCase().trim(), words = w.split(/\s+/).filter(Boolean)
  if (!w) return all.slice(0, MAX)
  const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const starts = words.map((x) => new RegExp(`(?:^|[\\s/._-])${escape(x)}`))
  // Each word of what you typed must be in the name: a name that starts with all of it first, then
  // names where each word starts a word, then names that have each word, then folders, then ids.
  const rank = (s: SessionMeta) => {
    const t = s.title.toLowerCase(), dir = baseName(s.cwd).toLowerCase()
    if (t.startsWith(w)) return 0
    if (starts.every((re) => re.test(t))) return 1
    if (words.every((x) => t.includes(x))) return 2
    if (words.every((x) => dir.includes(x) || t.includes(x))) return 3
    if (localId(s.id).startsWith(w)) return 4
    return -1
  }
  return all.map((s) => [s, rank(s)] as const).filter(([, r]) => r >= 0)
    .sort((a, b) => a[1] - b[1] || Number(!!a[0].archived) - Number(!!b[0].archived) || away(a[0]) - away(b[0]) || b[0].lastActivity - a[0].lastActivity)
    .slice(0, MAX).map(([s]) => s)
}

// The menu, over the page at the caret: above it when there is more room above (the message box
// is at the bottom of the screen), else below it. The room is the part of the page you see
// (visibleBox): on a phone the keyboard covers the bottom of the page and iOS pans the page, so
// window.innerHeight put the menu under the keyboard.
export function MentionMenu({ list, index, at, machine = currentMachine(), onPick, onMark }: { list: SessionMeta[]; index: number; at: DOMRect; machine?: string; onPick(s: SessionMeta): void; onMark(i: number): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; max: number } | null>(null)
  // The keyboard opens, closes and pans the page after the menu shows: place it again then.
  const [moved, setMoved] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const again = () => setMoved((n) => n + 1)
    vv.addEventListener('resize', again)
    vv.addEventListener('scroll', again)
    return () => { vv.removeEventListener('resize', again); vv.removeEventListener('scroll', again) }
  }, [])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const v = visibleBox(), w = el.offsetWidth
    const roomAbove = at.top - v.top - 14, roomBelow = v.bottom - at.bottom - 14
    const above = roomAbove > roomBelow
    const max = Math.max(80, Math.min(420, above ? roomAbove : roomBelow))
    el.style.maxHeight = `${max}px`
    const h = el.offsetHeight
    setPos({
      left: Math.max(v.left + 8, Math.min(at.left - 10, v.right - w - 8)) - v.fixed.left,
      top: (above ? Math.max(v.top + 8, at.top - h - 6) : Math.min(v.bottom - h - 8, at.bottom + 6)) - v.fixed.top,
      max,
    })
  }, [at.left, at.top, at.bottom, list.length, moved])
  return createPortal(
    <div ref={box} className="mention-menu" data-pid="mention-menu" role="listbox"
      style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.max } : { visibility: 'hidden', left: 0, top: 0 }}
      onMouseDown={(e) => e.preventDefault()}>
      {list.map((s, i) => { const far = machineOf(s.id) !== machine ? machineOf(s.id) : null; return (
        <button key={s.id} role="option" aria-selected={i === index} className={`mention-row${i === index ? ' on' : ''}`}
          onMouseMove={() => { if (i !== index) onMark(i) }} onClick={() => onPick(s)}>
          <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={18} child={!!s.parentId} />
          <span className="mention-main">
            <span className="mention-title">{s.title}</span>
            <span className="mention-sub">{far != null && <><CloudIcon size={11} className="mention-cloud" /> {far ? labelOf(far) : 'this machine'} · {s.readOnly ? 'asks first · ' : ''}</>}{baseName(s.cwd)} · {s.archived ? 'archived · ' : ''}{timeAgo(s.lastActivity)}</span>
          </span>
          <span className="mention-id mono">@{localId(s.id)}</span>
        </button>
      ) })}
    </div>,
    document.body,
  )
}
