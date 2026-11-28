// Workspaces: areas of work kept apart, one level above the sidebar's groups. Each session,
// each group and each artifact is in a workspace; the sidebar shows one workspace at a time.
// Every machine keeps the list in its settings, and the browser keeps the lists of all your
// machines the same (web/src/store.ts): the list with the newest `workspacesAt` wins.
// "main" is always there: you can rename it and move it, not remove it.

// icon: a Lucide icon's name (shared/lucide.json).
export type Workspace = { id: string; name: string; icon?: string }

export const MAIN = 'main'
// The workspace that the first start makes for the sessions in ~/Desktop/Lessons
// (server/index.ts); a fixed id, so that two machines that make it agree.
export const LESSONS = 'lessons'

export const MAIN_WS: Workspace = { id: MAIN, name: 'Main' }

// A list as it can be kept: ids once each, a name for each, and main in it.
export function cleanWorkspaces(list: unknown): Workspace[] {
  const out: Workspace[] = []
  for (const w of Array.isArray(list) ? list : []) {
    if (!w || typeof w !== 'object') continue
    const id = String((w as any).id ?? '').trim(), name = String((w as any).name ?? '').trim().slice(0, 60)
    if (!id || out.some((x) => x.id === id)) continue
    const icon = typeof (w as any).icon === 'string' && /^[a-z0-9-]{1,40}$/.test((w as any).icon) ? (w as any).icon as string : undefined
    // Main's name was "main" until November 2026: it is "Main" now, unless you renamed it.
    out.push({ id, name: id === MAIN && (!name || name === 'main') ? 'Main' : name || 'Workspace', ...(icon ? { icon } : {}) })
  }
  if (!out.some((w) => w.id === MAIN)) out.unshift(MAIN_WS)
  return out
}

// The workspace a thing is in: its own if the list has it, else main (no value, or one you removed).
export const workspaceIn = (id: string | undefined | null, list: Workspace[]) => id && list.some((w) => w.id === id) ? id : MAIN
