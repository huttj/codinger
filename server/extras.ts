// Extras: code that a user adds to Codinger (extras/README.md). Each kind of extra has its own
// folder; today there is one kind, link-cards. An extra is a folder in it with an extra.json
// (title, description) and an index.ts, whose default export is an Extra (shared/linkpreview.ts).
// Codinger lists the folders in its own extras/<kind>/ (examples that ship with it) and in
// ~/.codinger/extras/<kind>/ (the user's own; a folder there with the same name wins). It loads an
// extra only when its switch in Settings is on: a new install runs none of them.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Extra, ExtraInfo, LinkHandler } from '../shared/linkpreview.ts'
import { DATA } from './store.ts'

const KIND = 'link-cards'
const DIRS: [ExtraInfo['source'], string][] = [
  ['codinger', path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extras', KIND)],
  ['user', path.join(DATA, 'extras', KIND)],
]

type Found = { id: string; title: string; description: string; dir: string; source: ExtraInfo['source'] }
type Loaded = { extra?: Extra; error?: string }
const loaded = new Map<string, Promise<Loaded>>()   // dir → the extra; an import runs once for each run of the server
let on: Record<string, boolean> = {}

// The switches from Settings (settings.extras). The server calls it at the start and after each change.
export function setExtras(s: Record<string, boolean> | undefined) { on = s ?? {} }

function found(): Found[] {
  const all = new Map<string, Found>()
  for (const [source, root] of DIRS) {
    let names: string[] = []
    try { names = fs.readdirSync(root) } catch { continue }
    for (const id of names) {
      const dir = path.join(root, id)
      if (!fs.existsSync(path.join(dir, 'index.ts'))) continue
      let meta: { title?: string; description?: string } = {}
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'extra.json'), 'utf8')) } catch { /* no extra.json: the folder's name */ }
      all.set(id, { id, title: String(meta.title ?? id), description: String(meta.description ?? ''), dir, source })
    }
  }
  return [...all.values()]
}

function load(f: Found): Promise<Loaded> {
  let p = loaded.get(f.dir)
  if (!p) {
    p = import(pathToFileURL(path.join(f.dir, 'index.ts')).href)
      .then((m) => ({ extra: m.default as Extra }))
      .catch((e) => ({ error: String(e?.message ?? e).split('\n')[0] }))
    loaded.set(f.dir, p)
  }
  return p
}

// The link handlers of the extras that are on, in the order of the folders. The id of a handler
// is "<extra>/<handler>".
export async function linkHandlers(): Promise<(LinkHandler & { key: string })[]> {
  const out: (LinkHandler & { key: string })[] = []
  for (const f of found()) {
    if (!on[f.id]) continue
    const { extra } = await load(f)
    for (const h of extra?.linkHandlers ?? []) out.push({ ...h, key: `${f.id}/${h.id}` })
  }
  return out
}

// The hosts whose cards the page gets in advance, from the extras that are on.
export async function extraPrefetchHosts(): Promise<string[]> {
  const out: string[] = []
  for (const f of found()) if (on[f.id]) out.push(...(await load(f)).extra?.prefetchHosts ?? [])
  return out
}

// The data of a post on X from the first extra that is on and has it, else null.
export async function extraXPost(id: string): Promise<unknown> {
  for (const f of found()) {
    if (!on[f.id]) continue
    const post = await (await load(f)).extra?.xPost?.(id).catch(() => null)
    if (post) return post
  }
  return null
}

// All extras, for Settings. An extra that is off shows only what its extra.json says.
export async function extrasInfo(): Promise<ExtraInfo[]> {
  return Promise.all(found().map(async (f) => {
    const base: ExtraInfo = { ...f, on: !!on[f.id], handlers: [], prefetchHosts: [] }
    if (!on[f.id]) return base
    const { extra, error } = await load(f)
    if (!extra) return { ...base, error }
    const status = await extra.status?.().catch((e) => String(e?.message ?? e)) ?? null
    return { ...base, status, handlers: (extra.linkHandlers ?? []).map((h) => ({ id: h.id, title: h.title, keep: h.keep })), prefetchHosts: extra.prefetchHosts ?? [] }
  }))
}
