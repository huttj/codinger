// The search for a folder of the New session dialog: the folders under your home folder by name,
// or, for a path you type, the folders in it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expandHome } from './store.ts'

const HOME = os.homedir()
const MAX = 40_000   // folders in the list
const DEPTH = 6      // levels under the home folder
const IN_REPO = 2    // levels under the top of a git repository
const FRESH = 60_000 // after this, a search starts a new walk, and answers from the last one
const WAIT = 1500    // how long a search waits for the first walk; then it answers from what is there

// Folders with nothing to work in, and those the system keeps for itself.
const SKIP = new Set(['node_modules', '__pycache__', 'site-packages', 'venv', '$RECYCLE.BIN'])
const SKIP_HOME = new Set(process.platform === 'darwin' ? ['Library', 'Music', 'Movies', 'Pictures'] : process.platform === 'win32' ? ['AppData'] : [])
// macOS shows these folders as one file.
const BUNDLE = /\.(app|framework|bundle|xcodeproj|xcworkspace|photoslibrary|imovielibrary|fcpbundle|logicx)$/i

let found: string[] = []
let at = 0
let walking: Promise<void> | null = null

// Level by level, so that the folders near the top come first and the limit cuts the deep ones.
async function walk() {
  const out: string[] = []
  // The first walk fills the list as it goes, for a search that does not wait for its end.
  if (!at) found = out
  let level = [{ dir: HOME, left: DEPTH }]
  while (level.length && out.length < MAX) {
    const next: typeof level = []
    let i = 0
    await Promise.all(Array.from({ length: 16 }, async () => {
      while (i < level.length && out.length < MAX) {
        const { dir, left } = level[i++]
        let list: fs.Dirent[]
        try { list = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { continue }
        const below = dir !== HOME && list.some((e) => e.name === '.git') ? Math.min(left, IN_REPO) : left
        for (const e of list) {
          if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name) || BUNDLE.test(e.name) || (dir === HOME && SKIP_HOME.has(e.name))) continue
          if (out.length >= MAX) break
          const p = path.join(dir, e.name)
          out.push(p)
          if (below > 1) next.push({ dir: p, left: below - 1 })
        }
      }
    }))
    level = next
  }
  found = out
  at = Date.now()
}

async function folders(): Promise<string[]> {
  if (!walking && Date.now() - at > FRESH) walking = walk().finally(() => { walking = null })
  if (!at && walking) await Promise.race([walking, new Promise((ok) => setTimeout(ok, WAIT))])
  return found
}

// How well a name fits a word: lower is better, -1 not at all.
function fit(name: string, w: string): number {
  const i = name.indexOf(w)
  return name === w ? 0 : i === 0 ? 1 : i > 0 && /[^\p{L}\p{N}]/u.test(name[i - 1]) ? 2 : i > 0 ? 3 : -1
}
const depth = (p: string) => p.split(path.sep).length
const best = (list: { p: string; s: number }[]) => list.filter((x) => x.s >= 0)
  .sort((a, b) => a.s - b.s || depth(a.p) - depth(b.p) || a.p.length - b.p.length || a.p.localeCompare(b.p)).map((x) => x.p)

// Absolute paths, the best first. A path (~/…, /… or C:\…) finds the folders in its parent, then those
// deeper under it. Else each word must be in the path, and the last one in the folder's own name.
export async function searchFolders(query: string, max = 40): Promise<string[]> {
  const q = query.trim()
  if (!q) return []
  if (/^~(?=$|[/\\])/.test(q) || path.isAbsolute(q)) {
    const typed = expandHome(q)
    const inside = q === '~' || /[/\\]$/.test(q)
    const dir = path.resolve(inside ? typed : path.dirname(typed))
    const name = inside ? '' : path.basename(typed).toLowerCase()
    let list: fs.Dirent[] = []
    try { list = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { /* no such folder */ }
    const near = best(list.filter((e) => e.name.startsWith('.') === name.startsWith('.') && isDir(dir, e))
      .map((e) => ({ p: path.join(dir, e.name), s: name ? fit(e.name.toLowerCase(), name) : 0 })))
    if (!name || near.length >= max) return near.slice(0, max)
    const under = dir.endsWith(path.sep) ? dir : dir + path.sep
    const deep = best((await folders()).filter((p) => p.startsWith(under)).map((p) => ({ p, s: fit(path.basename(p).toLowerCase(), name) })))
    return [...new Set([...near, ...deep])].slice(0, max)
  }
  const words = q.toLowerCase().split(/[\s/\\]+/).filter(Boolean)
  const last = words.pop()
  if (!last) return []
  return best((await folders()).map((p) => {
    // Without the home folder: its name is in each path.
    const l = p.slice(HOME.length).toLowerCase(), cut = l.lastIndexOf(path.sep) + 1
    return { p, s: words.every((w) => l.slice(0, cut).includes(w)) ? fit(l.slice(cut), last) : -1 }
  })).slice(0, max)
}

function isDir(dir: string, e: fs.Dirent): boolean {
  if (!e.isSymbolicLink()) return e.isDirectory()
  try { return fs.statSync(path.join(dir, e.name)).isDirectory() } catch { return false }
}
