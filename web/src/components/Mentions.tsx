// The @ menu of a text field (Inputs.tsx): an @ at the start of a word lists the sessions, and
// what you type after it, spaces too, narrows the list (each word by name or folder, or an id). Up
// and down mark one, Enter or Tab puts "@<its id> " in the text, and Escape or the right arrow
// closes the menu; it closes by itself when nothing matches. The field shows the id as a pill
// with the session's critter and name (mdlive.ts: mention). On a wide screen a preview of the session
// marked shows beside the list (SessionPreview.tsx), with Preview on (off at first). The sessions are those of the field's machine,
// since an id names a session on one machine; archived ones come last.

import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionMeta } from '../../../shared/types.ts'
import { currentMachine, localId, machineOf, state } from '../store.ts'
import { fatigue, timeAgo } from '../util.ts'
import { Mascot } from './Mascot.tsx'
import { SessionPreview } from './SessionPreview.tsx'
import { baseName } from './FileView.tsx'

const MAX = 8

// The sessions for what follows the @: a name that starts with it, then a word in the name that
// does, then a name or folder that has it, then an id that starts with it. The most recent first in each.
export function mentionMatches(q: string, machine = currentMachine()): SessionMeta[] {
  const all = state.sessions.filter((s) => s.kind === 'worker' && machineOf(s.id) === machine)
    .sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || b.lastActivity - a.lastActivity)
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
    .sort((a, b) => a[1] - b[1] || Number(!!a[0].archived) - Number(!!b[0].archived) || b[0].lastActivity - a[0].lastActivity)
    .slice(0, MAX).map(([s]) => s)
}

const wide = () => matchMedia('(min-width: 900px) and (pointer: fine)').matches
// Whether the menu shows a preview of the session marked. Off at first; kept for next time.
const PREVIEW_KEY = 'codinger.mentionPreview'

// The menu, over the page at the caret: above it when there is more room above (the message box
// is at the bottom of the screen), else below it.
export function MentionMenu({ list, index, at, onPick, onMark }: { list: SessionMeta[]; index: number; at: DOMRect; onPick(s: SessionMeta): void; onMark(i: number): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)
  const [on, setOn] = useState(() => localStorage.getItem(PREVIEW_KEY) === '1')
  const turn = () => { localStorage.setItem(PREVIEW_KEY, on ? '0' : '1'); setOn(!on) }
  const preview = wide() && on
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    const above = at.top > window.innerHeight - at.bottom
    setPos({
      above,
      left: Math.max(8, Math.min(at.left - 10, window.innerWidth - w - 8)),
      top: above ? Math.max(8, at.top - h - 6) : Math.min(window.innerHeight - h - 8, at.bottom + 6),
    })
  }, [at.left, at.top, at.bottom, list.length, preview])
  const cur = list[index]
  return createPortal(
    // The list and the preview are two cards side by side, each as tall as it needs; their edges
    // nearest the caret line up.
    <div ref={box} className={`mention-menu${preview ? ' with-preview' : ''}${pos?.above ? ' above' : ''}`} data-pid="mention-menu" role="listbox"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
      onMouseDown={(e) => e.preventDefault()}>
      <div className="mention-list">
        {list.map((s, i) => (
          <button key={s.id} role="option" aria-selected={i === index} className={`mention-row${i === index ? ' on' : ''}`}
            onMouseMove={() => { if (i !== index) onMark(i) }} onClick={() => onPick(s)}>
            <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={18} child={!!s.parentId} />
            <span className="mention-main">
              <span className="mention-title">{s.title}</span>
              <span className="mention-sub">{baseName(s.cwd)} · {s.archived ? 'archived · ' : ''}{timeAgo(s.lastActivity)}</span>
            </span>
            <span className="mention-id mono">@{localId(s.id)}</span>
          </button>
        ))}
        {wide() && <div className="mention-help muted">
          <button className={`pal-sort pal-toggle${on ? ' on' : ''}`} data-pid="mention-preview-toggle" aria-pressed={on} onClick={turn}>Preview</button>
        </div>}
      </div>
      {preview && cur && <div className="mention-preview"><SessionPreview s={cur} /></div>}
    </div>,
    document.body,
  )
}
