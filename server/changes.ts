// Who changed the files with uncommitted changes in a git repository: a Codinger session's tool call
// (an edit, or a shell command), or you (an editor, or any program outside the agents). When a tool
// call that can change files starts, Codinger asks git which files have changes and reads those that
// changed since it last looked: those changes are yours. When the call ends, it looks again: a file
// changed after the call started is the session's. An edit can run before Codinger reads the file
// at its start: then the text before the edit (the new text with the edit undone) shows your
// changes, if any, and goes in first as yours. Each file keeps its versions with their author (DATA/changes), from the text of
// its last commit on, and blame per line comes from the versions in order (filehistory.ts keep). A
// file that git shows clean again loses its versions. The Changes view gets this with the diff
// (server/index.ts, web/src/authors.ts).
// A shell command can change a file in any way, and another session's change that Codinger did not
// see yet can be in the same version. So the lines that a version from a shell command adds are the
// session's only where the command's text has them (checkLines); the others are "not sure" (maybe),
// with the session as the possible author. A command that runs git to write files (checkout, merge,
// stash, ...) gets lines that no command holds from git's history: those are "from git" (git), with
// the session that ran the command. A file that a command's program wrote almost all of (PROGRAM_SHARE
// of its new lines, and PROGRAM_MIN lines or more, are in no text) is "from a program" (program).

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { DATA } from './store.ts'
import { keep } from './filehistory.ts'
import { touch } from './touched.ts'

// who: a session's id, 'you', or 'unknown' (changed before Codinger looked at the file the first time).
// claim: the session said these changes are its own (claim_changes): lines of text (from 1), or all.
// maybe: lines of text (from 1) that the version added and whose author is not sure: the text of the
// shell command that made the version does not have them. who is the possible author.
// git: as maybe, for a command that ran git to write files: git wrote these lines, in a command of who.
// program: as maybe, for a file that a program of who's command wrote almost all of.
type Version = { ts: number; who: string; text: string; claim?: [number, number][] | 'all'; maybe?: [number, number][]; git?: [number, number][]; program?: [number, number][] }

const DIR = path.join(DATA, 'changes')
fs.mkdirSync(DIR, { recursive: true })
const MAX = 1024 * 1024   // a longer file keeps no versions
const TOOLS = /^(Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit|Agent|Task|Delete|Move)$/   // the tool calls that can change files (PowerShell: Claude Code on Windows; Delete, Move: ACP agents)
const SHELL = /^(Bash|PowerShell)$/
const PROGRAM_MIN = 20, PROGRAM_SHARE = 0.9
// A git command that writes files from git's history (with options such as -C <dir> before it).
const GIT_WRITE = /\bgit\s+(?:-[Cc]\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*(?:checkout|switch|restore|reset|merge|rebase|cherry-pick|revert|stash|pull|apply|am)\b/

const fileOf = (p: string) => path.join(DIR, `${createHash('sha1').update(p).digest('hex').slice(0, 16)}.jsonl`)
const cache = new Map<string, Version[]>()
const seen = new Map<string, string>()   // by file: its mtime and size when Codinger last read it

const run = (args: string[], cwd: string) => new Promise<string | null>((ok) => {
  execFile('git', args, { cwd, timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, out) => ok(err ? null : String(out)))
})

// The top folder of the git repository of a folder, or null when it is in none. Each tool call of
// each session looks, so the answer is kept for a while: a folder seldom moves into or out of a repository.
const tops = new Map<string, { top: string | null; at: number }>()
async function topOf(dir: string): Promise<string | null> {
  const t = tops.get(dir)
  if (t && Date.now() - t.at < 5 * 60_000) return t.top
  const top = (await run(['rev-parse', '--show-toplevel'], dir))?.trim() || null
  tops.set(dir, { top, at: Date.now() })
  return top
}

function versions(p: string): Version[] {
  let v = cache.get(p)
  if (v) return v
  v = []
  try { for (const l of fs.readFileSync(fileOf(p), 'utf8').split('\n')) if (l.trim()) try { v.push(JSON.parse(l)) } catch { /* torn */ } } catch { /* none yet */ }
  cache.set(p, v)
  return v
}
function add(p: string, v: Version) {
  versions(p).push(v)
  fs.appendFileSync(fileOf(p), JSON.stringify(v) + '\n')
}
function forget(p: string) {
  cache.delete(p)
  seen.delete(p)
  fs.rm(fileOf(p), { force: true }, () => {})
}

// One look at a time in each repository; files a repository had changed the last time.
const busy = new Map<string, Promise<void>>()
const dirty = new Map<string, Set<string>>()
// The tool calls that run now, by id: when they started.
const open = new Map<string, number>()
// When the oldest call that runs now started. A call with no end after OPEN_MAX (its process
// stopped) does not count any more.
const OPEN_MAX = 2 * 3600_000
function openFrom(): number {
  const now = Date.now()
  for (const [id, ts] of open) if (now - ts > OPEN_MAX) open.delete(id)
  return Math.min(Infinity, ...open.values())
}

export function toolStarted(cwd: string, id: string, tool: string, ts: number) {
  if (!TOOLS.test(tool)) return
  open.set(id, ts)
  // A file the call changes at once has a newer time than its start, and waits for its end. So does
  // a file that another call changed while it runs: that call takes it when it ends.
  queue(cwd, () => look(cwd, 'you', Infinity, openFrom() - 100))
}

// A tool call of a session ended: started is when it started, input what it got.
export function toolEnded(cwd: string, id: string, tool: string, input: any, sid: string, started: number) {
  open.delete(id)
  if (!TOOLS.test(tool)) return
  const file = typeof input?.file_path === 'string' ? path.resolve(cwd, input.file_path) : null
  const edits: { old: string; new: string; all?: boolean }[] = tool === 'Edit' ? [{ old: input.old_string, new: input.new_string, all: !!input.replace_all }]
    : tool === 'MultiEdit' && Array.isArray(input?.edits) ? input.edits.map((e: any) => ({ old: e.old_string, new: e.new_string, all: !!e.replace_all })) : []
  // A shell command: the lines it adds must be in its text, or in the text of the session's recent
  // calls (checkLines). A script that the command runs (python3 fix.py) has its text in the call
  // that wrote the script: a Write, an Edit, or an earlier command with a heredoc.
  const own = tool === 'Write' ? input?.content : tool === 'Edit' ? input?.new_string : SHELL.test(tool) ? input?.command
    : tool === 'MultiEdit' && Array.isArray(input?.edits) ? input.edits.map((e: any) => e?.new_string ?? '').join('\n') : undefined
  const evidence = SHELL.test(tool) && typeof input?.command === 'string' ? [input.command, ...recentOf(sid)].join('\n') : undefined
  if (typeof own === 'string') remember(sid, own)
  // A call on one file (Edit, Write, NotebookEdit) takes only that file: another file that changed
  // while it ran is another call's (it takes it when it ends), or yours.
  const nb = typeof input?.notebook_path === 'string' ? path.resolve(cwd, input.notebook_path) : null
  let only: string | undefined
  const one = /^(Edit|MultiEdit|Write)$/.test(tool) ? file : tool === 'NotebookEdit' ? nb : null
  if (one) try { only = fs.realpathSync(one) } catch { only = one }
  const shell = evidence != null ? { text: evidence, git: GIT_WRITE.test(String(input.command)) } : undefined
  queue(cwd, () => look(cwd, sid, started, Infinity, file && edits.every((e) => typeof e.old === 'string' && typeof e.new === 'string') ? { file, edits } : undefined, shell, only))
}

// ---- the text check ------------------------------------------------------------------

// The text of each session's recent calls that can write a script: the latest RECENT_N within
// RECENT_MS, at most RECENT_CHARS in all.
const RECENT_N = 30, RECENT_MS = 2 * 3600_000, RECENT_CHARS = 1_000_000
const recent = new Map<string, { ts: number; text: string }[]>()
function remember(sid: string, text: string) {
  if (!text) return
  const now = Date.now()
  let list = [...(recent.get(sid) ?? []), { ts: now, text }].filter((x) => now - x.ts < RECENT_MS).slice(-RECENT_N)
  while (list.length > 1 && list.reduce((t, x) => t + x.text.length, 0) > RECENT_CHARS) list = list.slice(1)
  recent.set(sid, list)
}
const recentOf = (sid: string) => (recent.get(sid) ?? []).filter((x) => Date.now() - x.ts < RECENT_MS).map((x) => x.text)

// The lines of b that a does not have, by index in b: a line diff (LCS) after the lines that both
// start and end with are cut off, so that a small change in a large file costs little.
function addedLines(a: string[], b: string[]): number[] {
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let e = 0
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const mid = keep(a.slice(s, a.length - e), b.slice(s, b.length - e))
  const out: number[] = []
  mid.forEach((x, j) => { if (x == null) out.push(s + j) })
  return out
}

// The common escapes of a shell or script string, undone: a line in the file can be "it's" where
// the command has 'it\'s' or "a\nb".
const unescaped = (t: string) => t.replace(/\\(n|t|r|'|"|`|\$|\\)/g, (_, c: string) => c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c)
// A line with no letters or digits, or a very short one ("}", "</div>", ""), proves nothing.
const neutral = (t: string) => t.length < 4 || !/[A-Za-z0-9]{2}/.test(t)
const words = (t: string) => t.match(/[A-Za-z0-9_$]{2,}/g) ?? []

// The lines (from 1) of next that it adds to prev and that the command's text does not have: their
// author is not sure. A line is in the text when the text has it (with or without the escapes undone),
// or when the text has nine tenths of its words (at least three). A neutral line takes the verdict of
// the nearest line with proof in its run of added lines; a run with no such line is the session's.
export function checkLines(prev: string, next: string, evidence: string): { maybe: [number, number][]; added: number; unsure: number } {
  const b = next.split('\n')
  const added = addedLines(prev.split('\n'), b)
  if (!added.length) return { maybe: [], added: 0, unsure: 0 }
  const ev = evidence, ev2 = unescaped(evidence)
  let bag: Set<string> | null = null
  const found = (t: string) => {
    if (ev.includes(t) || ev2.includes(t)) return true
    const w = words(t)
    if (w.length < 3) return false
    bag ??= new Set(words(ev2))
    return w.filter((x) => bag!.has(x)).length >= w.length * 0.9
  }
  // Runs of lines next to each other; in each, a verdict for each line with proof.
  const verdict = new Map<number, boolean>()
  for (const j of added) { const t = b[j].trim(); if (!neutral(t)) verdict.set(j, found(t)) }
  const runs: number[][] = []
  for (const j of added) { const r = runs.at(-1); if (r && r.at(-1) === j - 1) r.push(j); else runs.push([j]) }
  // The nearest verdict of each line in its run, from one pass forward and one back (a run can have
  // thousands of lines, such as a JSON file that a command wrote).
  const bad = new Set<number>()
  for (const r of runs) {
    const back: (number | null)[] = new Array(r.length).fill(null)
    for (let i = r.length - 1, at: number | null = null; i >= 0; i--) { if (verdict.has(r[i])) at = i; back[i] = at }
    for (let i = 0, at: number | null = null; i < r.length; i++) {
      if (verdict.has(r[i])) at = i
      const near = at == null ? back[i] : back[i] == null || i - at <= back[i]! - i ? at : back[i]
      if (near != null && !verdict.get(r[near])) bad.add(r[i])
    }
  }
  const maybe: [number, number][] = []
  for (const j of [...bad].sort((x, y) => x - y)) { const r = maybe.at(-1); if (r && r[1] === j) r[1] = j + 1; else maybe.push([j + 1, j + 1]) }
  return { maybe, added: added.length, unsure: bad.size }
}

// The text before the edits: the new text with them undone, last first; null when it does not fit.
function undo(text: string, edits: { old: string; new: string; all?: boolean }[]): string | null {
  for (const e of [...edits].reverse()) {
    if (!e.new || !text.includes(e.new)) return null
    text = e.all ? text.split(e.new).join(e.old) : text.replace(e.new, () => e.old)
  }
  return text
}

function queue(cwd: string, f: () => Promise<void>): Promise<void> {
  const next = (busy.get(cwd) ?? Promise.resolve()).then(f).catch(() => {})
  busy.set(cwd, next)
  return next
}

// Before the Changes view shows a file: what changed since the last tool call is yours, except a
// change made while a tool call runs, which waits for that call to end.
export function refresh(cwd: string): Promise<void> {
  const until = openFrom() - 100
  return queue(cwd, () => look(cwd, 'you', Infinity, until))
}

// A shell command: the text to look for its lines in, and whether it ran git to write files.
type Shell = { text: string; git: boolean }

async function look(cwd: string, sid: string, started: number, until = Infinity, edit?: { file: string; edits: { old: string; new: string; all?: boolean }[] }, shell?: Shell, only?: string) {
  let editReal: string | null = null
  if (edit) try { editReal = fs.realpathSync(edit.file) } catch {}
  const top = await topOf(cwd)
  if (!top) return
  const st = await run(['status', '--porcelain', '-z', '--untracked-files=all'], top)
  if (st == null) return
  const now = new Set<string>()
  const recs = st.split('\0')
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    if (r.length < 4) continue
    if (r[0] === 'R' || r[0] === 'C') i++
    now.add(path.join(top, r.slice(3)))
  }
  for (const p of dirty.get(top) ?? []) if (!now.has(p)) forget(p)
  dirty.set(top, now)
  for (const p of now) {
    let s: fs.Stats
    try { s = fs.statSync(p) } catch { continue }
    if (!s.isFile() || s.mtimeMs >= until) continue
    // only: the call changed one file. Another one that changed while it ran waits, unseen, for the
    // next look: the end of the call that changed it, or a look that gives it to you.
    if (only && sid !== 'you' && s.mtimeMs >= started - 100 && p !== only) {
      let real = p
      try { real = fs.realpathSync(p) } catch {}
      if (real !== only) continue
    }
    const key = `${s.mtimeMs}:${s.size}`
    if (seen.get(p) === key) continue
    seen.set(p, key)
    // The session's list of the files it changed (server/touched.ts), which a commit does not clear. Only
    // a change that no look saw before: another session's edit that ended first (while a long shell
    // command of this one ran) is that session's.
    if (sid !== 'you' && s.mtimeMs >= started - 100) touch(sid, p, 'wrote', s.mtimeMs)
    if (s.size > MAX) continue
    const text = fs.readFileSync(p, 'utf8')
    const vs = versions(p)
    if (vs.at(-1)?.text === text) continue
    const mine = s.mtimeMs >= started - 100
    const had = vs.length > 0
    if (!had) {
      const base = await run(['show', `HEAD:${path.relative(top, p).split(path.sep).join('/')}`], top)
      add(p, { ts: 0, who: 'base', text: base ?? '' })
    }
    if (mine && p === editReal) {
      const before = undo(text, edit!.edits)
      if (before != null && before !== vs.at(-1)!.text) add(p, { ts: Date.now(), who: had ? 'you' : 'unknown', text: before })
    }
    let lines: { maybe?: [number, number][]; git?: [number, number][]; program?: [number, number][] } = {}
    if (mine && sid !== 'you' && shell) {
      const c = checkLines(vs.at(-1)!.text, text, shell.text)
      // A file that a program of the command wrote almost all of (a generator, a copy, a download):
      // the lines are from that program, not "not sure".
      const program = c.added >= PROGRAM_MIN && c.unsure >= c.added * PROGRAM_SHARE
      if (c.maybe.length) lines = shell.git ? { git: c.maybe } : program ? { program: c.maybe } : { maybe: c.maybe }
    }
    add(p, { ts: Date.now(), who: mine ? sid : had ? 'you' : 'unknown', text, ...lines })
  }
}

// Who wrote each line of the file now (by its number, from 1), and who removed each line of its last
// commit (by its number there); null where Codinger does not know. None when it keeps no versions.
// The versions must start from the text of the last commit (a commit since then makes them useless).
// maybe: the lines added whose author is not sure (Version.maybe), by number, with the possible author.
// git: the lines that git wrote (Version.git), with the session that ran the git command.
// program: the lines that a program wrote (Version.program), with the session that ran the command.
export async function whoChanged(p: string): Promise<{ add: Record<number, string>; del: Record<number, string>; maybe: Record<number, string>; git: Record<number, string>; program: Record<number, string> } | null> {
  const vs = versions(p)
  if (vs.length < 2) return null
  const top = await topOf(path.dirname(p))
  const head = top ? await run(['show', `HEAD:${path.relative(top, p).split(path.sep).join('/')}`], top) : null
  // A git show that failed (a timeout when many sessions run) is not a commit: keep the history. A
  // new file has no text in the last commit, and its first version is empty.
  if (head == null && vs[0].text !== '') return null
  if ((head ?? '') !== vs[0].text) { forget(p); return null }
  // By version: which one wrote each line now, and which one removed each line of the commit.
  let lines = vs[0].text.split('\n')
  let from: number[] = lines.map(() => 0)
  // How sure the version that added each line is: sure, maybe (not sure), git (git wrote it), or
  // program (a program of the command wrote it).
  let sure: ('sure' | 'maybe' | 'git' | 'program')[] = lines.map(() => 'sure')
  const inside = (r: [number, number][] | undefined, n: number) => !!r?.some(([a, b]) => n >= a && n <= b)
  let alive: (number | null)[] = lines.map((_, i) => i)   // where each line of the commit is now
  const removed: Record<number, number> = {}
  vs.forEach((v, k) => {
    if (!k) return
    const next = v.text.split('\n')
    const kept = keep(lines, next)
    const back = new Map<number, number>()
    kept.forEach((x, j) => { if (x != null) back.set(x, j) })
    sure = kept.map((x, j) => x != null ? sure[x] : inside(v.git, j + 1) ? 'git' : inside(v.program, j + 1) ? 'program' : inside(v.maybe, j + 1) ? 'maybe' : 'sure')
    from = kept.map((x, j) => x == null ? k : from[x])
    alive = alive.map((at, i) => {
      if (at == null) return null
      const j = back.get(at)
      if (j == null) { removed[i + 1] = k; return null }
      return j
    })
    lines = next
    // A claim takes the lines it names, and the lines of the commit that the same versions removed.
    if (v.claim) {
      const take = from.map((f, j) => f > 0 && (v.claim === 'all' || (v.claim as [number, number][]).some(([a, b]) => j + 1 >= a && j + 1 <= b)))
      const by = new Set(from.filter((_, j) => take[j]))
      from = from.map((f, j) => take[j] ? k : f)
      sure = sure.map((x, j) => take[j] ? 'sure' : x)
      for (const [i, r] of Object.entries(removed)) if (v.claim === 'all' || by.has(r)) removed[Number(i)] = k
    }
  })
  const who = (k: number) => vs[k].who
  const added: Record<number, string> = {}, maybe: Record<number, string> = {}, git: Record<number, string> = {}, program: Record<number, string> = {}
  from.forEach((f, j) => { if (f > 0 && who(f) !== 'unknown') ({ sure: added, maybe, git, program })[sure[j]][j + 1] = who(f) })
  const del: Record<number, string> = {}
  for (const [i, r] of Object.entries(removed)) if (who(r) !== 'unknown') del[Number(i)] = who(r)
  return { add: added, del, maybe, git, program }
}

// A session says that changes in a file are its own: lines of the file as it is now, or all of them.
// What changed before and was not looked at yet counts as yours first. Returns how many of the
// file's changed lines it now has, or a reason why it has none.
export async function claim(cwd: string, file: string, sid: string, lines: [number, number][] | 'all'): Promise<number | string> {
  await refresh(cwd)
  let p = file
  try { p = fs.realpathSync(file) } catch { return 'There is no such file.' }
  const vs = versions(p)
  if (vs.length < 2) return 'Git shows no uncommitted changes in it (or it is over 1 MB).'
  let text: string
  try { text = fs.readFileSync(p, 'utf8') } catch { return 'Codinger cannot read it.' }
  add(p, { ts: Date.now(), who: sid, text, claim: lines })
  const w = await whoChanged(p)
  return w ? Object.values(w.add).filter((x) => x === sid).length + Object.values(w.del).filter((x) => x === sid).length : 0
}
