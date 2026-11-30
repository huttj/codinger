// Sharing: what a machine lets each caller see and do through web.codinger.app. A caller is one of
// your other machines, or a browser signed in at web.codinger.app (shared/remote.ts: Caller). The
// machine keeps its sharing in remote.json (server/remote.ts), and only a page on the machine itself
// can change it. The machine checks each request from the hub against it (server/sharing.ts).
//
// mode 'all': everything, with everyone (as before sharing existed; the default).
// mode 'none': nothing, with no one.
// mode 'custom': for each caller (a machine's id, or WEB), a level for each workspace, and whether
// it can manage the machine (restart, update, settings, AGENTS.md, MCP servers). A caller or a
// workspace with no entry gets nothing.
//
// read: the caller sees the workspace's sessions, their transcripts and the files they show, and
// can change nothing. write: it can also use them: send messages, start sessions there, answer
// permission prompts. An agent runs commands as you, so write is not a limit on what it can do.

import type { Caller } from './remote.ts'

export type Level = 'read' | 'write'
export type Grant = { ws?: Record<string, Level>; manage?: boolean }
export type Sharing = { mode: 'all' | 'none' | 'custom'; callers?: Record<string, Grant> }

// The key of the browsers signed in at web.codinger.app.
export const WEB = 'web'
export const DEFAULT_SHARING: Sharing = { mode: 'all' }

export const callerKey = (c: Caller) => c.kind === 'web' ? WEB : c.id

// What one caller can do. all: everything. null: nothing.
export type Access = { all: true } | { all: false; ws: Record<string, Level>; manage: boolean }

export function accessFor(s: Sharing, key: string | null): Access | null {
  if (s.mode === 'all') return { all: true }
  if (s.mode === 'none' || !key) return null
  const g = s.callers?.[key]
  const ws = Object.fromEntries(Object.entries(g?.ws ?? {}).filter(([, l]) => l === 'read' || l === 'write')) as Record<string, Level>
  if (!Object.keys(ws).length && !g?.manage) return null
  return { all: false, ws, manage: !!g?.manage }
}

// A value from a request or a file, as it can be kept.
export function cleanSharing(x: unknown): Sharing {
  const v = x && typeof x === 'object' ? x as Record<string, unknown> : {}
  const mode = v.mode === 'none' || v.mode === 'custom' ? v.mode : 'all'
  if (mode !== 'custom') return { mode }
  const callers: Record<string, Grant> = {}
  for (const [k, g] of Object.entries(v.callers && typeof v.callers === 'object' ? v.callers as Record<string, unknown> : {})) {
    if (!/^[\w-]{1,64}$/.test(k) || !g || typeof g !== 'object') continue
    const ws: Record<string, Level> = {}
    for (const [w, l] of Object.entries((g as Grant).ws ?? {})) if (l === 'read' || l === 'write') ws[String(w).slice(0, 64)] = l
    callers[k] = { ...(Object.keys(ws).length ? { ws } : {}), ...((g as Grant).manage ? { manage: true } : {}) }
  }
  return { mode, callers }
}
