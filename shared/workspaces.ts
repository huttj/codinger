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

// ---- changes, not lists ---------------------------------------------------------------
//
// Each machine keeps, for each workspace, its name, its icon and its place in the list, each with
// the time of its last change, and the time it was removed (and where its sessions went). Two
// states merge field by field: the later change wins, and a removal wins over any change before
// or after it. So a rename on one machine and a move on another both stay, and a removal reaches
// every machine with the place its sessions go. The browser merges the states of the machines
// that share everything with it and sends each one what it does not have (web/src/store.ts).
// `workspaces` in the settings is the list made from the state, for pages and machines from
// before December 2026.

export type WsEntry = { name: string; nameAt: number; icon?: string; iconAt: number; order: number; orderAt: number; removed?: number; moveTo?: string }
export type WsState = Record<string, WsEntry>

export function mergeWs(a: WsState, b: WsState): WsState {
  const out: WsState = {}
  for (const id of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[id], y = b[id]
    if (!x || !y) { out[id] = { ...(x ?? y)! }; continue }
    const name = y.nameAt > x.nameAt || (y.nameAt === x.nameAt && y.name > x.name) ? y : x
    const icon = y.iconAt > x.iconAt || (y.iconAt === x.iconAt && (y.icon ?? '') > (x.icon ?? '')) ? y : x
    const order = y.orderAt > x.orderAt || (y.orderAt === x.orderAt && y.order > x.order) ? y : x
    const gone = (y.removed ?? 0) > (x.removed ?? 0) ? y : x
    out[id] = {
      name: name.name, nameAt: name.nameAt, ...(icon.icon ? { icon: icon.icon } : {}), iconAt: icon.iconAt, order: order.order, orderAt: order.orderAt,
      ...(gone.removed ? { removed: gone.removed, ...(gone.moveTo ? { moveTo: gone.moveTo } : {}) } : {}),
    }
  }
  return out
}

// The list a state makes: the workspaces not removed, in their order. Main is never removed.
export function listOf(s: WsState): Workspace[] {
  const live = Object.entries(s).filter(([id, e]) => !e.removed || id === MAIN).sort(([a, x], [b, y]) => x.order - y.order || a.localeCompare(b))
  return cleanWorkspaces(live.map(([id, e]) => ({ id, name: e.name, ...(e.icon ? { icon: e.icon } : {}) })))
}

// A list, as changes at the time `at` to the state `prev`: only what differs gets that time.
// moveTo: for a workspace the list no longer has, where its sessions go.
export function changesOf(list: Workspace[], at: number, prev: WsState = {}, moveTo: Record<string, string> = {}): WsState {
  const out: WsState = {}
  const before = listOf(prev).map((w) => w.id), now = list.map((w) => w.id)
  const moved = before.join('\n') !== now.join('\n')
  list.forEach((w, i) => {
    const p = prev[w.id]
    const live = p && !p.removed
    out[w.id] = {
      name: w.name, nameAt: live && p.name === w.name ? p.nameAt : at,
      ...(w.icon ? { icon: w.icon } : {}), iconAt: live && (p.icon ?? '') === (w.icon ?? '') ? p.iconAt : at,
      order: moved || !live ? i : p.order, orderAt: moved || !live ? at : p.orderAt,
    }
  })
  for (const [id, p] of Object.entries(prev)) if (!out[id] && !p.removed && id !== MAIN) out[id] = { ...p, removed: at, ...(moveTo[id] ? { moveTo: moveTo[id] } : {}) }
  return out
}

export const latestWs = (s: WsState) => Math.max(0, ...Object.values(s).flatMap((e) => [e.nameAt, e.iconAt, e.orderAt, e.removed ?? 0]))
export const sameWs = (a: WsState | undefined, b: WsState) => JSON.stringify(mergeWs(a ?? {}, {})) === JSON.stringify(mergeWs(b, {}))

// A state from a request, as it can be kept.
export function cleanWsState(x: unknown): WsState {
  const out: WsState = {}
  const t = (v: unknown) => Number.isFinite(v) && (v as number) >= 0 ? v as number : 0
  for (const [id, e] of Object.entries(x && typeof x === 'object' ? x as Record<string, any> : {})) {
    if (!/^[\w-]{1,64}$/.test(id) || !e || typeof e !== 'object') continue
    const icon = typeof e.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(e.icon) ? e.icon : undefined
    out[id] = {
      name: String(e.name ?? '').trim().slice(0, 60) || 'Workspace', nameAt: t(e.nameAt), ...(icon ? { icon } : {}), iconAt: t(e.iconAt),
      order: Number.isFinite(e.order) ? e.order : 0, orderAt: t(e.orderAt),
      ...(t(e.removed) ? { removed: t(e.removed), ...(typeof e.moveTo === 'string' ? { moveTo: e.moveTo.slice(0, 64) } : {}) } : {}),
    }
  }
  return out
}
