// The button that opens the chat beside an artifact or an app (ArtifactChat.tsx), and what the chat needs
// before it loads. ArtifactChat.tsx loads on its first use (Artifacts.tsx).

import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Artifact } from '../../../shared/artifacts.ts'
import type { LocalApp } from '../../../shared/apps.ts'
import type { SessionMeta } from '../../../shared/types.ts'
import { changed, globalId, localId, machineOf, state } from '../store.ts'
import { moveTip } from '../tooltip.ts'

const Svg = ({ size = 14, children }: { size?: number; children: React.ReactNode }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
)
// Two speech bubbles: a chat, not a comment (CommentIcon is one bubble).
export const ChatIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M2 3h8v5.5H6L3.5 10.5V8.5H2z" /><path d="M10 5.5h4V11h-1.5v2L10 11H7v-2.5" /></Svg>

// The folder of an artifact, on its machine.
export const folderOf = (a: Artifact) => { const dir = state.machines[machineOf(a.name)]?.artifactsDir; return dir ? `${dir}/${localId(a.name)}` : '' }

// The session the chat of each artifact showed last (none: the start of a new one).
export const chatKey = (name: string) => `codinger.artifactChat.${name}`
// Whether the chat shows: one choice for every artifact and app, kept in this browser.
export const chatOpen = () => localStorage.getItem('codinger.artifactChat') === 'on'
export const setChatOpen = (on: boolean) => { localStorage.setItem('codinger.artifactChat', on ? 'on' : 'off'); changed() }
// Where the comments on the page wait while the chat has no session yet: they go with the
// first message, which starts the session on the artifact's machine (ArtifactChat.tsx).
export const newChatKey = (name: string) => globalId(machineOf(name), `new-chat:${localId(name)}`)
// Whether the chat shows at the left of the page, not at its right: one choice for every artifact.
export const chatLeft = () => localStorage.getItem('codinger.artifactChatSide') === 'left'
export const setChatLeft = (on: boolean) => { localStorage.setItem('codinger.artifactChatSide', on ? 'left' : 'right'); changed() }

// The session the chat of an artifact shows ('': the start of a new one), and how to pick another.
// The page's comments go to that session too (Artifacts.tsx: ChatBody).
export function useChatSession(name: string): [string, (id: string) => void] {
  const [sid, setSid] = useState<string>(() => localStorage.getItem(chatKey(name)) ?? '')
  useEffect(() => setSid(localStorage.getItem(chatKey(name)) ?? ''), [name])
  const pick = (id: string) => { setSid(id); if (id) localStorage.setItem(chatKey(name), id); else localStorage.removeItem(chatKey(name)) }
  return [sid, pick]
}

// The same for an app, by its name and port: each run of it has a new id. Until you pick one, its chat is the
// session that opened it, s; NEW: you picked a new session.
export const appChatName = (s: SessionMeta, a: LocalApp) => globalId(machineOf(s.id), `app:${a.name}:${a.port}`)
const NEW = 'new'
export function useAppChatSession(s: SessionMeta, a: LocalApp | undefined): [string, (id: string) => void] {
  const [got, pick] = useChatSession(a ? appChatName(s, a) : '')
  const known = got && got !== NEW && state.sessions.some((x) => x.id === got)
  return [got === NEW ? '' : known ? got : s.id, (id) => pick(id || NEW)]
}

// Where the button shows: its distances in px from the right and the bottom of the page, one
// choice for every artifact, kept in this browser. The CSS keeps it inside the page when the page
// is smaller (.artifact-chat-btn).
const posKey = 'codinger.artifactChatBtn'
type Pos = { right: number; bottom: number }
const readPos = (): Pos | null => {
  try { const p = JSON.parse(localStorage.getItem(posKey) ?? 'null'); return p && typeof p.right === 'number' && typeof p.bottom === 'number' ? p : null } catch { return null }
}

// The button at the bottom right of the page that opens the chat. A drag moves it, and its tip
// with it (tooltip.ts flips the tip above or below it to keep it in the window); a click opens the chat.
export function ChatButton({ onClick, className = '', what = 'artifact' }: { onClick(): void; className?: string; what?: 'artifact' | 'app' }) {
  const [pos, setPos] = useState<Pos | null>(readPos)
  const [moving, setMoving] = useState(false)
  return (
    <button
      className={`artifact-chat-btn${moving ? ' moving' : ''} ${className}`}
      style={pos ? ({ '--chat-btn-right': `${pos.right}px`, '--chat-btn-bottom': `${pos.bottom}px` } as React.CSSProperties) : undefined}
      data-tip={`Chat about this ${what} · drag to move`}
      aria-label={`Chat about this ${what}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        const el = e.currentTarget, page = el.offsetParent as HTMLElement | null
        if (!page) return
        el.setPointerCapture(e.pointerId)
        const x0 = e.clientX, y0 = e.clientY
        const r = el.getBoundingClientRect(), box = page.getBoundingClientRect()
        const right0 = box.right - r.right, bottom0 = box.bottom - r.bottom
        let dragged = false, last: Pos | null = null
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - x0, dy = ev.clientY - y0
          if (!dragged && Math.hypot(dx, dy) < 4) return
          if (!dragged) { dragged = true; setMoving(true) }
          const m = 4
          last = {
            right: Math.round(Math.max(m, Math.min(box.width - r.width - m, right0 - dx))),
            bottom: Math.round(Math.max(m, Math.min(box.height - r.height - m, bottom0 - dy))),
          }
          // The tip goes with the button: it renders now, then the tip takes its new place.
          flushSync(() => setPos(last))
          moveTip()
        }
        const up = () => {
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
          el.removeEventListener('pointercancel', up)
          if (!dragged) return
          setMoving(false)
          if (last) localStorage.setItem(posKey, JSON.stringify(last))
          // A drag is not a click: the click that follows the pointerup does not open the chat.
          el.addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault() }, { capture: true, once: true })
          setTimeout(() => el.blur())
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
        el.addEventListener('pointercancel', up)
      }}
      onClick={onClick}
    ><ChatIcon size={16} /></button>
  )
}
