// Writes that survive a crash or a power loss, and reads that fall back on old versions.
//
// writeSafe writes a temporary file, flushes it to the disk (fsync), and renames it over the
// file, so the file is always a whole version: the old one or the new one. With keep, it also
// keeps old versions in backups/<name>/ beside the file:
//   <name>.bak         the version before the last write (a hard link, so no copy)
//   backups/<name>/<ms><ext>  at most one new snapshot each 5 minutes; of these it keeps the
//                      oldest and the newest under 5 minutes, 1 hour, 1 day and 1 week old,
//                      and the newest that is older than a week.
// readSafe reads the file. When it is missing or does not parse, it moves a damaged file to
// <name>.corrupt-<ms>, so that no later write erases it, and reads the newest old version that
// parses. It never returns a damaged version: the caller then starts empty.

import fs from 'node:fs'
import path from 'node:path'

const MIN = 60_000
const EVERY = 5 * MIN
// The ages that split the snapshots into windows; each window keeps its oldest and its newest.
const AGES = [0, 5 * MIN, 60 * MIN, 24 * 60 * MIN, 7 * 24 * 60 * MIN]

let n = 0
const backupDir = (file: string) => path.join(path.dirname(file), 'backups', path.basename(file))
const bakOf = (file: string) => file + '.bak'

function fsyncDir(dir: string) {
  if (process.platform === 'win32') return  // Windows cannot open a folder to flush it
  try { const fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* best effort */ }
}

export function writeSafe(file: string, data: string, opts: { mode?: number; keep?: boolean } = {}) {
  const tmp = `${file}.${process.pid}.${n++}.tmp`
  const fd = fs.openSync(tmp, 'w', opts.mode ?? 0o644)
  try { fs.writeSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  try {
    // A missing file (none yet, or moved away as damaged) leaves the old .bak as it is.
    if (opts.keep && fs.existsSync(file)) {
      const link = bakOf(file) + '.new'
      fs.rmSync(link, { force: true })
      try { fs.linkSync(file, link); fs.renameSync(link, bakOf(file)) } catch { fs.rmSync(link, { force: true }) }
    }
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
  fsyncDir(path.dirname(file))
  if (opts.keep) try { snapshot(file, data, opts.mode) } catch (e) { console.warn('snapshot', file, (e as Error).message) }
}

// The same, for a caller that must not throw (a save on a timer): it logs the error.
export function writeSafeQuiet(file: string, data: string, opts: { mode?: number; keep?: boolean } = {}) {
  try { writeSafe(file, data, opts) } catch (e) { console.warn('writeSafe', file, (e as Error).message) }
}

// Newest first.
export function snapshots(file: string): { at: number; path: string }[] {
  const dir = backupDir(file)
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names.flatMap((f) => /^\d+\./.test(f) && !f.endsWith('.tmp') ? [{ at: parseInt(f), path: path.join(dir, f) }] : [])
    .sort((a, b) => b.at - a.at)  // newest first
}

function snapshot(file: string, data: string, mode?: number) {
  snapshotBy(file, (to) => fs.writeFileSync(to, data, { mode: mode ?? 0o644 }))
}

// A snapshot that the caller writes to the path it gets: a database copies itself (VACUUM INTO,
// server/store.ts). Same times and same old versions kept as for a file.
export function snapshotBy(file: string, write: (to: string) => void) {
  const now = Date.now()
  const all = snapshots(file)
  if (all[0] && now - all[0].at < EVERY) return
  const dir = backupDir(file)
  fs.mkdirSync(dir, { recursive: true })
  const to = path.join(dir, `${now}${path.extname(file)}`)
  fs.rmSync(to + '.tmp', { force: true })
  write(to + '.tmp')
  fs.renameSync(to + '.tmp', to)
  all.unshift({ at: now, path: to })
  const keep = new Set<string>()
  for (let i = 0; i < AGES.length; i++) {
    const inWindow = all.filter((s) => now - s.at >= AGES[i] && (i + 1 === AGES.length || now - s.at < AGES[i + 1]))
    if (!inWindow.length) continue
    keep.add(inWindow[0].path)                                              // newest
    if (i + 1 < AGES.length) keep.add(inWindow[inWindow.length - 1].path)  // oldest, to age into the next window
  }
  for (const s of all) if (!keep.has(s.path)) fs.rmSync(s.path, { force: true })
}

// The parsed file, or its newest old version that parses, or undefined (nothing saved yet,
// or nothing good). parse may throw to reject a version (for example a wrong format).
export function readSafe<T>(file: string, parse: (raw: string) => T = JSON.parse): T | undefined {
  let raw: string | null = null
  try { raw = fs.readFileSync(file, 'utf8') } catch { /* missing */ }
  if (raw != null) {
    try { if (raw.trim()) return parse(raw) } catch { /* damaged */ }
    const moved = `${file}.corrupt-${Date.now()}`
    try { fs.renameSync(file, moved); console.warn(`${path.basename(file)} did not parse; moved it to ${moved}`) } catch { /* leave it */ }
  }
  for (const old of [bakOf(file), ...snapshots(file).map((s) => s.path)]) {
    try {
      const text = fs.readFileSync(old, 'utf8')
      if (!text.trim()) continue
      const v = parse(text)
      console.warn(`${path.basename(file)}: read the old version ${old}`)
      return v
    } catch { /* try an older one */ }
  }
  return undefined
}

// A file that only grows by appends (an event log): flush what the appends wrote to the disk.
export function flushFile(file: string) {
  try { const fd = fs.openSync(file, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* best effort */ }
}
