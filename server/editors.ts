// The sessions that changed files in a folder, for the session list of an app's chat
// (web/src/components/ArtifactChat.tsx: appSessions). A session often changes an app from a folder above
// it, and does not open or run the app itself.
// As server/search.ts, this reads Codinger's copy of each transcript once, keeps only the paths, and
// then reads only what a file grew by. Changes of subagents and shell commands: server/touched.ts.

import fs from 'node:fs'
import path from 'node:path'
import type { Event, SessionMeta } from '../shared/types.ts'
import { eventsFile, expandHome } from './store.ts'
import { fileOfTool, touchedOf } from './touched.ts'

type Doc = { size: number; files: Set<string> }
const docs = new Map<string, Doc>()
const EDIT = /"name":"(?:Write|Edit|MultiEdit|NotebookEdit)"/

async function wroteOf(m: SessionMeta): Promise<Set<string>> {
  const file = eventsFile(m.id)
  let size = 0
  try { size = (await fs.promises.stat(file)).size } catch { docs.delete(m.id); return new Set() }
  const had = docs.get(m.id)
  if (had?.size === size) return had.files
  // A reset session has a new, shorter file.
  const from = had && size > had.size ? had.size : 0
  const files = new Set(from ? had!.files : [])
  const buf = Buffer.alloc(size - from)
  const f = await fs.promises.open(file, 'r')
  let n = 0
  try { n = (await f.read(buf, 0, buf.length, from)).bytesRead } finally { await f.close() }
  // Only whole lines: a turn may be part way through its write.
  const end = buf.subarray(0, n).lastIndexOf(0x0a)
  for (const line of buf.subarray(0, end + 1).toString('utf8').split('\n')) {
    if (!EDIT.test(line)) continue
    let e: Event
    try { e = JSON.parse(line) } catch { continue }
    if (e.t !== 'assistant') continue
    for (const b of e.blocks) {
      const t = b.type === 'tool_use' ? fileOfTool(b.name, b.input, m.cwd) : null
      if (t?.kind === 'wrote') files.add(t.file)
    }
  }
  docs.set(m.id, { size: from + end + 1, files })
  return files
}

const fold = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p
// A session's own notes are in its folder, and say nothing about the app.
const NOTES = /[\\/]\.codinger[\\/]notes[\\/]/

export async function editorsOf(dir: string, metas: SessionMeta[]): Promise<string[]> {
  const root = path.resolve(expandHome(dir))
  const roots = new Set([root])
  try { roots.add(fs.realpathSync(root)) } catch { /* gone: its path as it was */ }
  const starts = [...roots].map((r) => fold(r.endsWith(path.sep) ? r : r + path.sep))
  const inside = (p: string) => !NOTES.test(p) && starts.some((s) => fold(p).startsWith(s))
  const out: string[] = []
  for (const m of metas) {
    if ([...touchedOf(m.id)].some(([p, t]) => t.wrote && inside(p))) { out.push(m.id); continue }
    try { if ([...await wroteOf(m)].some(inside)) out.push(m.id) } catch { /* unreadable */ }
  }
  return out
}
