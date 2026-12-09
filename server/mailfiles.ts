// Files that go with a message from one session to another (send_message and reply, files).
// The receiver gets a copy in its own directory, in .codinger/mail/<folder>/, so it can read it
// with its usual tools, and the sender can change or delete its own file after the send.
// Nothing reaches the receiver before the message goes in: until then (your OK, the end of the
// receiver's turn), a copy waits in DATA/mail-out/ (stage), and moves to the receiver's directory
// as the message goes in (arrive). A message to another machine carries the files in its body
// (server/remotemail.ts), after your OK if it needs one.

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { MailFile } from '../shared/types.ts'
import { DATA, expandHome } from './store.ts'

export const MAX_FILES = 20
// A message to a session on this machine: a copy on the same disk.
const MAX_LOCAL = 50 * 1024 * 1024
// A message to another machine goes through the hub as JSON, with the files in base64.
export const MAX_REMOTE = 8 * 1024 * 1024
const mb = (n: number) => `${Math.round(n / 104857.6) / 10} MB`

type Found = { abs: string; name: string; size: number }

// The files a session named, from its directory: each a file (not a folder), all of them
// under the limit. An error says what is wrong, for the sender to fix.
export function findFiles(cwd: string, files: unknown, remote = false): Found[] {
  if (files == null) return []
  const list = (Array.isArray(files) ? files : [files]).map(String).filter((x) => x.trim())
  if (list.length > MAX_FILES) throw new Error(`Attach at most ${MAX_FILES} files to one message. Put more in a zip file.`)
  const out: Found[] = []
  for (const p of list) {
    const abs = path.resolve(cwd, expandHome(p.trim()))
    let st: fs.Stats
    try { st = fs.statSync(abs) } catch { throw new Error(`No file ${abs}`) }
    if (st.isDirectory()) throw new Error(`${abs} is a folder. Attach its files, or a zip file of it.`)
    if (!st.isFile()) throw new Error(`${abs} is not a file`)
    out.push({ abs, name: path.basename(abs), size: st.size })
  }
  const total = out.reduce((n, f) => n + f.size, 0), max = remote ? MAX_REMOTE : MAX_LOCAL
  if (total > max) throw new Error(`The files come to ${mb(total)}: the limit is ${mb(max)}${remote ? ' for a message to another machine' : ''}. Send a smaller file, or give its path.`)
  return out
}

// A name that is safe as a file name, unique in its folder.
function freeName(dir: string, want: string, taken: Set<string>): string {
  const clean = path.basename(want).replace(/[\x00-\x1f/\\:`]/g, '_').trim() || 'file'
  const ext = path.extname(clean), stem = clean.slice(0, clean.length - ext.length) || clean
  let name = clean
  for (let n = 2; taken.has(name) || fs.existsSync(path.join(dir, name)); n++) name = `${stem} (${n})${ext}`
  taken.add(name)
  return name
}

// The files, in the receiver's directory: .codinger/mail/<folder>/. src: a path, or the bytes.
export function dropFiles(cwd: string, files: { name: string; src: string | Buffer }[]): MailFile[] {
  if (!files.length) return []
  const base = path.join(cwd, '.codinger', 'mail')
  const dir = path.join(base, `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 6)}`)
  fs.mkdirSync(dir, { recursive: true })
  // Out of git, as the notes and the pastes are.
  const ignore = path.join(base, '.gitignore')
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
  const taken = new Set<string>()
  return files.map((f) => {
    const file = path.join(dir, freeName(dir, f.name, taken))
    if (typeof f.src === 'string') fs.copyFileSync(f.src, file)
    else fs.writeFileSync(file, f.src)
    return { name: path.basename(file), path: file, size: fs.statSync(file).size }
  })
}

// A message waits (for your OK, or for the receiver's turn to end) with a copy of its files in
// the data folder of the machine where it waits: DATA/mail-out/<folder>/. The copies go to the
// receiver's directory just before the message goes in (arrive), and go away after a no (discard).
const OUT = path.join(DATA, 'mail-out')
export function stage(files: { name: string; src: string | Buffer }[]): MailFile[] {
  if (!files.length) return []
  const dir = path.join(OUT, randomUUID().slice(0, 8))
  fs.mkdirSync(dir, { recursive: true })
  const taken = new Set<string>()
  return files.map((f) => {
    const file = path.join(dir, freeName(dir, f.name, taken))
    if (typeof f.src === 'string') fs.copyFileSync(f.src, file)
    else fs.writeFileSync(file, f.src)
    return { name: path.basename(file), path: file, size: fs.statSync(file).size }
  })
}
const stagedDir = (files?: MailFile[]) => {
  const dir = files?.[0] && path.dirname(files[0].path)
  return dir && path.dirname(dir) === OUT ? dir : null
}
// The message goes in: its files, from the copy that waited, to the receiver's directory.
export function arrive(cwd: string, files: MailFile[]): MailFile[] {
  const dir = stagedDir(files)
  if (!dir) return files
  const out = dropFiles(cwd, files.filter((f) => fs.existsSync(f.path)).map((f) => ({ name: f.name, src: f.path })))
  fs.rmSync(dir, { recursive: true, force: true })
  return out
}
// The message did not go: the copy that waited goes too.
export function discard(files?: MailFile[]) {
  const dir = stagedDir(files)
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
}

// The files of a message from another machine, from its body: [{ name, data (base64) }].
export function fromBody(files: unknown): { name: string; src: Buffer }[] {
  if (!Array.isArray(files)) return []
  if (files.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files go with one message`)
  const out = files.map((f) => ({ name: String(f?.name ?? 'file').slice(0, 200), src: Buffer.from(String(f?.data ?? ''), 'base64') }))
  if (out.reduce((n, f) => n + f.src.length, 0) > MAX_REMOTE) throw new Error(`The files are over ${mb(MAX_REMOTE)}`)
  return out
}
