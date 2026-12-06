// On-disk state, all under ~/.codinger:
//   sessions.json        every session's metadata
//   events/<id>.jsonl    each session's event log, append-only
//   images/<sha>.<ext>   images pasted into replies (content-addressed)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Event, ImageRef, SessionMeta, Settings } from '../shared/types.ts'
import { MODEL_ID } from '../shared/models.ts'
import { flushFile, readSafe, writeSafe, writeSafeQuiet } from './safefile.ts'

const OLD_DATA = path.join(os.homedir(), '.codiner')
export const DATA = process.env.CODINGER_HOME ?? process.env.CODINER_HOME ?? homeData()
// Codinger was called Codiner until October 2026. Move ~/.codiner once, and leave a link
// there for the sessions and tasks that a restart keeps running, which still use the old path.
function homeData(): string {
  const data = path.join(os.homedir(), '.codinger')
  if (fs.existsSync(data) || !fs.existsSync(OLD_DATA) || fs.lstatSync(OLD_DATA).isSymbolicLink()) return data
  // Windows can't move a folder in use (a running task's log, a process's working
  // directory): stay in the old one until a start when it can.
  try { fs.renameSync(OLD_DATA, data) } catch { return OLD_DATA }
  // A junction needs no rights on Windows, where a symbolic link does.
  try { fs.symlinkSync(data, OLD_DATA, process.platform === 'win32' ? 'junction' : 'dir') } catch { /* no link */ }
  return data
}
const EVENTS = path.join(DATA, 'events')
export const IMAGES = path.join(DATA, 'images')
export const MEDIA = path.join(DATA, 'media')
const PROMPTS = path.join(DATA, 'prompts')
for (const d of [DATA, EVENTS, IMAGES, MEDIA, PROMPTS]) fs.mkdirSync(d, { recursive: true })

const SESSIONS = path.join(DATA, 'sessions.json')
const SETTINGS = path.join(DATA, 'settings.json')

export function loadSessions(): SessionMeta[] {
  // A damaged sessions.json gives way to its last good version (server/safefile.ts), never to an empty list.
  const all = readSafe<SessionMeta[]>(SESSIONS, (raw) => { const v = JSON.parse(raw); if (!Array.isArray(v)) throw new Error('not a list'); return v })
  if (!all) return []
  // The lead agent (and the master before it) is gone: its session is left out, and the next
  // save drops it. Its folder (~/.codinger/lead) and its event log stay on disk. The drafts
  // it left in workers (inbox) and the flag that held them (drafting) are left out too.
  return all.filter((m) => (m.kind as string) === 'worker' || m.kind == null)
    .map(({ inbox: _i, drafting: _d, ...m }: SessionMeta & { inbox?: unknown; drafting?: unknown }) => m)
    .map((m) => m.cwd.startsWith(OLD_DATA + path.sep) ? { ...m, cwd: DATA + m.cwd.slice(OLD_DATA.length) } : m)
}

let saveTimer: NodeJS.Timeout | null = null
export function saveSessions(all: () => SessionMeta[]) {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      writeSafe(SESSIONS, JSON.stringify(all(), null, 1), { keep: true })
    } catch (e) {
      // On Windows the rename fails (EPERM, EBUSY) while another process, such as a
      // virus scanner, has sessions.json open. Try again on the next tick of the timer.
      console.warn('saveSessions:', (e as Error).message)
      saveSessions(all)
    }
  }, 200)
}

export function loadSettings(): Settings {
  try {
    // The lead agent's settings (auto-send, its folders' order) went with it.
    const { masterAutoSend: _m, leadAutoSend: _l, groupOrder: _g, ...s } = readSafe<Settings & Record<string, unknown>>(SETTINGS) ?? {}
    return s
  } catch { return {} }
}
export function saveSettings(s: Settings) { writeSafe(SETTINGS, JSON.stringify(s, null, 1), { keep: true }) }

// Context window per model. Claude Code only reports it in a turn's result, so
// remember what each model reported and use it from the start next time.
const WINDOWS = path.join(DATA, 'windows.json')
const windows: Record<string, number> = readSafe(WINDOWS) ?? {}
export function knownWindow(model: string | null | undefined): number {
  if (model && windows[model]) return windows[model]
  return model && /-[5-9]/.test(model) ? 1_000_000 : 200_000 // the 5.x models have 1M windows
}
export function learnWindow(model: string, w: number) {
  if (!model || !w || windows[model] === w) return
  windows[model] = w
  writeSafeQuiet(WINDOWS, JSON.stringify(windows, null, 1))
}

// What the default model ('') and each alias (opus, sonnet...) turned out to be, as
// Claude Code reported when a session started, so a new session can show it at once.
const MODELS = path.join(DATA, 'models.json')
const models: Record<string, string> = readSafe(MODELS) ?? {}
const isAlias = (model: string | null | undefined) => !model || !model.includes('-')
export function resolveModel(model: string | null | undefined): string | null {
  return isAlias(model) ? models[model ?? ''] ?? model ?? null : model!
}
export function aliasModels(): Record<string, string> { return { ...models } }
export function learnModel(asked: string | null | undefined, got: string) {
  addModels([got])
  if (!isAlias(asked) || !got || models[asked ?? ''] === got) return
  models[asked ?? ''] = got
  writeSafeQuiet(MODELS, JSON.stringify(models, null, 1))
}

// Model IDs found after the build: on Anthropic's models page (server/models.ts) or
// run by a session. checkedAt: when the page was last read.
const FOUND = path.join(DATA, 'model-versions.json')
const found: { checkedAt?: number; ids: string[] } = readSafe(FOUND) ?? { ids: [] }
export const foundModels = () => found
export function addModels(ids: string[], checked = false) {
  const add = [...new Set(ids)].filter((id) => MODEL_ID.test(id) && !found.ids.includes(id))
  if (!add.length && !checked) return
  found.ids.push(...add)
  if (checked) found.checkedAt = Date.now()
  writeSafeQuiet(FOUND, JSON.stringify(found, null, 1))
}

export const eventsFile = (id: string) => path.join(EVENTS, `${id}.jsonl`)

export function readEvents(id: string): Event[] {
  let raw = ''
  try { raw = fs.readFileSync(eventsFile(id), 'utf8') } catch { return [] }
  // Codinger was called Codiner until October 2026: its messages and its tools had the old name.
  raw = raw.replaceAll('"from":"codiner"', '"from":"codinger"').replaceAll('"mcp__codiner__', '"mcp__codinger__')
  const out: Event[] = []
  for (const line of raw.split('\n')) if (line.trim()) try { out.push(JSON.parse(line)) } catch { /* torn write */ }
  return out
}

export function appendEvent(id: string, e: Event) {
  fs.appendFileSync(eventsFile(id), JSON.stringify(e) + '\n')
}

// Flush a session's event log to the disk: at the end of a turn, and after your message,
// so a power loss loses at most the events of the turn at work.
export function flushEvents(id: string) { flushFile(eventsFile(id)) }

export function writeEvents(id: string, events: Event[]) {
  writeSafe(eventsFile(id), events.map((e) => JSON.stringify(e) + '\n').join(''))
}

export function deleteEvents(id: string) {
  fs.rmSync(eventsFile(id), { force: true })
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

export function saveImage(dataUrl: string): ImageRef {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/s.exec(dataUrl)
  if (!m || !EXT[m[1]]) throw new Error('Unsupported image (use PNG, JPEG, GIF or WebP)')
  const buf = Buffer.from(m[2], 'base64')
  const name = `${createHash('sha256').update(buf).digest('hex').slice(0, 24)}.${EXT[m[1]]}`
  const file = path.join(IMAGES, name)
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf)
  return { url: `/api/images/${name}`, mediaType: m[1] }
}

export function imageFile(url: string): string | null {
  const name = /^\/api\/images\/([\w]+\.(png|jpg|gif|webp))$/.exec(url)?.[1]
  return name ? path.join(IMAGES, name) : null
}

export function expandHome(p: string): string {
  return p === '~' ? os.homedir() : /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p
}

// A session's system prompt goes to claude as a file: on Windows the whole command
// line must fit in 32,767 characters, and the prompt alone can be bigger.
export function promptFile(id: string, text: string): string {
  const f = path.join(PROMPTS, `${id}.md`)
  fs.writeFileSync(f, text)
  return f
}

// The prompt file a session started with last, if it has one: a session keeps it (server/session.ts).
export function keptPrompt(id: string): string | null {
  const f = path.join(PROMPTS, `${id}.md`)
  return fs.existsSync(f) ? f : null
}

export const promptHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
