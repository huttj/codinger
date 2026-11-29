// The button that opens the chat beside an artifact (ArtifactChat.tsx), and what the chat needs
// before it loads. ArtifactChat.tsx loads on its first use (Artifacts.tsx).

import { useEffect, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts.ts'
import { changed, state } from '../store.ts'

const Svg = ({ size = 14, children }: { size?: number; children: React.ReactNode }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
)
// Two speech bubbles: a chat, not a comment (CommentIcon is one bubble).
export const ChatIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M2 3h8v5.5H6L3.5 10.5V8.5H2z" /><path d="M10 5.5h4V11h-1.5v2L10 11H7v-2.5" /></Svg>

// The folder of an artifact on the server's machine.
export const folderOf = (a: Artifact) => state.artifactsDir ? `${state.artifactsDir}/${a.name}` : ''

// The session the chat of each artifact showed last (none: the start of a new one).
export const chatKey = (name: string) => `codinger.artifactChat.${name}`
// Whether the chat shows: one choice for every artifact, kept in this browser.
export const chatOpen = () => localStorage.getItem('codinger.artifactChat') === 'on'
export const setChatOpen = (on: boolean) => { localStorage.setItem('codinger.artifactChat', on ? 'on' : 'off'); changed() }
// Where the comments on the page wait while the chat has no session yet: they go with the
// first message, which starts the session (ArtifactChat.tsx).
export const newChatKey = (name: string) => `new-chat:${name}`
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

// The button at the bottom right of the page that opens the chat.
export function ChatButton({ onClick }: { onClick(): void }) {
  return <button className="artifact-chat-btn" data-tip="Chat about this artifact" aria-label="Chat about this artifact" onClick={onClick}><ChatIcon size={16} /></button>
}

