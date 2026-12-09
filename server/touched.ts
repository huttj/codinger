// The files that each session read or changed where its messages do not show it: the tool calls
// of its subagents, and the files its shell commands changed (server/changes.ts). The tool calls
// of the session itself are in its events (server/files.ts touchedBy). A commit does not clear
// the list. Kept in DATA/touched/<session>.json.

import fs from 'node:fs'
import path from 'node:path'
import { DATA, expandHome } from './store.ts'

// For each file (an absolute path): when the session last read it and last changed it (ms).
export type Touch = { read?: number; wrote?: number }

const DIR = path.join(DATA, 'touched')
fs.mkdirSync(DIR, { recursive: true })
const MAX = 2000   // the most files kept for a session; the oldest go first

const cache = new Map<string, Map<string, Touch>>()
const timers = new Map<string, NodeJS.Timeout>()
const fileOf = (sid: string) => path.join(DIR, `${sid.replace(/[^\w-]/g, '_')}.json`)

export function touchedOf(sid: string): Map<string, Touch> {
  let m = cache.get(sid)
  if (m) return m
  m = new Map()
  try { for (const [p, t] of Object.entries(JSON.parse(fs.readFileSync(fileOf(sid), 'utf8')) as Record<string, Touch>)) m.set(p, t) } catch { /* none yet */ }
  cache.set(sid, m)
  return m
}

export function touch(sid: string, file: string, kind: 'read' | 'wrote', ts = Date.now()) {
  if (!path.isAbsolute(file)) return
  try { file = fs.realpathSync(file) } catch { /* gone, or not there yet */ }
  const m = touchedOf(sid)
  const t = m.get(file) ?? {}
  m.delete(file)   // the newest last
  m.set(file, { ...t, [kind]: ts })
  if (m.size > MAX) m.delete(m.keys().next().value!)
  if (timers.has(sid)) return
  timers.set(sid, setTimeout(() => {
    timers.delete(sid)
    const tmp = fileOf(sid) + '.tmp'
    fs.writeFile(tmp, JSON.stringify(Object.fromEntries(m)), (err) => { if (!err) fs.rename(tmp, fileOf(sid), () => {}) })
  }, 2000))
}

// The file that a tool call reads or changes, and which of the two; null for other tools.
export function fileOfTool(name: string, input: any, cwd: string): { file: string; kind: 'read' | 'wrote' } | null {
  // show_file: a file the agent showed the user counts as one it read.
  const f = input?.file_path ?? input?.notebook_path ?? (/show_file$/.test(name) ? input?.path : undefined)
  if (typeof f !== 'string' || !f || /^[a-z][\w+.-]*:\/\//i.test(f)) return null
  const kind = /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) ? 'wrote' : /^(Read|NotebookRead)$|show_file$/.test(name) ? 'read' : null
  return kind && { file: path.resolve(expandHome(cwd), expandHome(f)), kind }
}
