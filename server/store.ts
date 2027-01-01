// On-disk state, all under ~/.codinger:
//   sessions.db          every session's metadata (SQLite, one row for each session)
//   events/<id>.jsonl    each session's event log, append-only
//   images/<sha>.<ext>   images pasted into replies (content-addressed)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Event, ImageRef, SessionMeta, Settings } from '../shared/types.ts'
import { MODEL_ID } from '../shared/models.ts'
import { flushFile, readSafe, snapshotBy, snapshots, writeSafe, writeSafeQuiet } from './safefile.ts'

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

// Session metadata is in SQLite: a save writes only the rows of the sessions that changed. Before,
// each change of any session wrote all of sessions.json again (1 MB for 500 sessions). The first
// start imports sessions.json and renames it to sessions.json.imported. Snapshots of the database
// go to backups/sessions.db/ (server/safefile.ts, snapshotBy). If no database can open, sessions.json
// is the store again, as before.
const SESSIONS_DB = path.join(DATA, 'sessions.db')
let db: DatabaseSync | null = null
let inDb = new Map<string, { json: string; pos: number }>()   // each session's row, as the database has it

function openDb(): DatabaseSync | null {
  const open = () => {
    const d = new DatabaseSync(SESSIONS_DB)
    d.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, pos INTEGER NOT NULL, json TEXT NOT NULL);`)
    d.prepare('SELECT count(*) FROM sessions').get()
    return d
  }
  try { return open() } catch (e) { console.warn('sessions.db:', (e as Error).message) }
  // A damaged database moves aside, so that no write erases it; the newest snapshot that opens takes its place.
  const at = Date.now()
  for (const x of ['', '-wal', '-shm']) try { fs.renameSync(SESSIONS_DB + x, `${SESSIONS_DB}.corrupt-${at}${x}`) } catch { /* none */ }
  for (const old of snapshots(SESSIONS_DB)) {
    try {
      fs.copyFileSync(old.path, SESSIONS_DB)
      const d = open()
      console.warn(`sessions.db: read the old version ${old.path}`)
      return d
    } catch { fs.rmSync(SESSIONS_DB, { force: true }) }
  }
  try { return open() } catch (e) { console.warn('sessions.db:', (e as Error).message); return null }
}

// A price in shared/prices.ts was wrong: spend-fixes.json holds what to add to each session's spend
// (usd, keep, and each kept hour), made by a script from the transcripts. It is applied once, at
// start, before the server uses the sessions; then it is renamed, so it is not applied again.
type SpendFix = { id: string; usd: number; keep?: number; hours?: Record<string, number> }
function applySpendFixes(all: SessionMeta[]): number {
  const file = path.join(DATA, 'spend-fixes.json')
  let fixes: SpendFix[]
  try { fixes = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return 0 }
  let n = 0
  for (const f of fixes) {
    const s = all.find((m) => m.id === f.id)?.spend
    if (!s) continue
    s.usd = Math.max(0, s.usd + f.usd)
    if (f.keep && s.keep != null) s.keep = Math.max(0, s.keep + f.keep)
    for (const h of s.hours ?? []) h[1] = Math.max(0, h[1] + (f.hours?.[h[0]] ?? 0))
    n++
  }
  fs.renameSync(file, path.join(DATA, `spend-fixes.applied-${Date.now()}.json`))
  console.log(`spend-fixes.json: corrected the spend of ${n} sessions`)
  return n
}

const readJsonList = (file: string) => readSafe<SessionMeta[]>(file, (raw) => { const v = JSON.parse(raw); if (!Array.isArray(v)) throw new Error('not a list'); return v })

export function loadSessions(): SessionMeta[] {
  db = openDb()
  let all: SessionMeta[] | undefined
  if (db) try {
    const rows = db.prepare('SELECT id, pos, json FROM sessions ORDER BY pos').all() as { id: string; pos: number; json: string }[]
    inDb = new Map(rows.map((r) => [r.id, { json: r.json, pos: r.pos }]))
    if (rows.length) all = rows.map((r) => JSON.parse(r.json))
  } catch (e) { console.warn('sessions.db:', (e as Error).message) }
  // No sessions in the database: the first start with it (or no database at all) reads sessions.json.
  // A damaged sessions.json gives way to its last good version (server/safefile.ts), never to an empty list.
  const fromJson = !all
  all ??= readJsonList(fs.existsSync(SESSIONS) || !db ? SESSIONS : `${SESSIONS}.imported`)
  if (!all) return []
  // The lead agent (and the master before it) is gone: its session is left out, and the next
  // save drops it. Its folder (~/.codinger/lead) and its event log stay on disk. The drafts
  // it left in workers (inbox) and the flag that held them (drafting) are left out too.
  const out = all.filter((m) => (m.kind as string) === 'worker' || m.kind == null)
    .map(({ inbox: _i, drafting: _d, ...m }: SessionMeta & { inbox?: unknown; drafting?: unknown }) => m)
    .map((m) => m.cwd.startsWith(OLD_DATA + path.sep) ? { ...m, cwd: DATA + m.cwd.slice(OLD_DATA.length) } : m)
  if (applySpendFixes(out) && db) writeRows(out)
  // The import: sessions.json goes in the database now, and gets a name that says it is not read any more.
  if (db && fromJson && writeRows(out) && fs.existsSync(SESSIONS)) {
    try { fs.renameSync(SESSIONS, `${SESSIONS}.imported`); console.log(`sessions.json: ${out.length} sessions are in sessions.db now`) } catch { /* it stays */ }
  }
  return out
}

// Writes the rows that changed, and deletes the rows of sessions that are gone, in one transaction.
// Returns false when the write failed.
function writeRows(list: SessionMeta[]): boolean {
  if (!db) return false
  const next = new Map(list.map((m, pos) => [m.id, { json: JSON.stringify(m), pos }]))
  const changed = [...next].filter(([id, r]) => { const o = inDb.get(id); return !o || o.json !== r.json || o.pos !== r.pos })
  const gone = [...inDb.keys()].filter((id) => !next.has(id))
  if (!changed.length && !gone.length) return true
  try {
    db.exec('BEGIN')
    const up = db.prepare('INSERT INTO sessions (id, pos, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET pos = excluded.pos, json = excluded.json')
    for (const [id, r] of changed) up.run(id, r.pos, r.json)
    const del = db.prepare('DELETE FROM sessions WHERE id = ?')
    for (const id of gone) del.run(id)
    db.exec('COMMIT')
    inDb = next
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* not in a transaction */ }
    console.warn('saveSessions:', (e as Error).message)
    return false
  }
  // At most one snapshot each 5 minutes (snapshotBy checks the time of the newest).
  try { snapshotBy(SESSIONS_DB, (to) => db!.prepare('VACUUM INTO ?').run(to)) } catch (e) { console.warn('sessions.db snapshot:', (e as Error).message) }
  return true
}

let saveTimer: NodeJS.Timeout | null = null
let lastAll: (() => SessionMeta[]) | null = null
export function saveSessions(all: () => SessionMeta[]) {
  lastAll = all
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (db) { if (!writeRows(all())) saveSessions(all); return }
    // No database: sessions.json, as before.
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
// A save that waits on its timer when the server stops goes now. The close moves the write-ahead
// log into sessions.db, so that a copy of that one file (a backup) has all of it.
process.on('exit', () => {
  if (!db) return
  if (saveTimer && lastAll) writeRows(lastAll())
  try { db.close() } catch { /* closed */ }
})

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
// cc: the version of Claude Code that ran it. A new Claude Code can map an alias to a
// newer model, so an alias learned with another version (or none: older files) is not
// used; the default ('') is, as there is no better guess for it.
const MODELS = path.join(DATA, 'models.json')
type Learned = { model: string; cc?: string }
const models: Record<string, Learned> = Object.fromEntries(Object.entries(readSafe<Record<string, string | Learned>>(MODELS) ?? {})
  .map(([k, v]) => [k, typeof v === 'string' ? { model: v } : v]))
const isAlias = (model: string | null | undefined) => !model || !model.includes('-')
// cc: the installed Claude Code's version; undefined when not known yet, then all count.
const current = (alias: string, cc: string | undefined) => alias === '' || !cc || models[alias]?.cc === cc
export function resolveModel(model: string | null | undefined, cc?: string): string | null {
  if (!isAlias(model)) return model!
  const alias = model ?? ''
  return (current(alias, cc) ? models[alias]?.model : undefined) ?? model ?? null
}
export function aliasModels(cc?: string): Record<string, string> {
  return Object.fromEntries(Object.entries(models).filter(([alias]) => current(alias, cc)).map(([alias, v]) => [alias, v.model]))
}
export function learnModel(asked: string | null | undefined, got: string, cc?: string) {
  addModels([got])
  const alias = asked ?? ''
  if (!isAlias(asked) || !got || (models[alias]?.model === got && models[alias]?.cc === cc)) return
  models[alias] = { model: got, cc }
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

// Your own system prompt as a conversation started with it (server/baseprompt.ts); null: Claude Code's default.
const baseFile = (id: string) => path.join(PROMPTS, `${id}.base.md`)
export function setBasePrompt(id: string, text: string | null) {
  if (text == null) fs.rmSync(baseFile(id), { force: true })
  else fs.writeFileSync(baseFile(id), text)
}
export const keptBasePrompt = (id: string): string | null => fs.existsSync(baseFile(id)) ? baseFile(id) : null

export const promptHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
