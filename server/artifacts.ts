// Artifacts: small HTML pages over data that agents make, each in its own folder
// under ~/.codinger/artifacts/<name>/, in the shape of a page on Prolifica:
//
//   index.html      the page; it reads its data with `await prolifica.data('slot')`
//   artifact.json   { title, description, slots: {slot: {kind, description}}, bindings: {slot: "data/x.csv"}, parent? }
//   instructions.md for agents: how to use and rebind this page (optional; published with it)
//   data/           the files the bindings name, and the source data they were made from
//                   (sources in artifact.json); subfolders are fine
//
// A second HTTP server, on a port of its own, runs them: never Codinger's origin,
// so an artifact's script cannot reach Codinger's API. It injects the bridge
// Prolifica's pages run with (fetched from Prolifica, kept up to date), so a page
// that works here works there unchanged.
//
// Codinger's own record of each (which session's tool calls wrote it, where it was
// published) is in ~/.codinger/artifacts.json, apart from the files agents write.

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import { DATA } from './store.ts'
import { ORIGIN, bytes as bytesThere, call, prolificaState } from './prolifica.ts'
import { makerOf, publishNote, unpublished, type Artifact, type ArtifactPublished, type ArtifactPublishing, type ArtifactTouch, type PartChange, type Visibility } from '../shared/artifacts.ts'
import { onCircle } from '../shared/circle.ts'
import { chatBridge } from '../shared/chat.ts'
import { runBridge } from '../shared/run.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import { artifactCosts, artifactCostsChanged, startArtifactCosts } from './artifactcost.ts'

export const ARTIFACTS = path.join(DATA, 'artifacts')
const RECORD = path.join(DATA, 'artifacts.json')
const BLOBS = path.join(DATA, 'artifact-versions')
const BRIDGE = path.join(DATA, 'bridge.js')
fs.mkdirSync(ARTIFACTS, { recursive: true })
fs.mkdirSync(BLOBS, { recursive: true })

// versions: what its files were (path -> sha256 of a blob in artifact-versions/) at each change.
// turn: "<session>:<seq>" of the turn that made it; later changes in that turn update it.
// note: what changed since the version before, in a few words (the agent's show_artifact change).
// parts: the same for each part of the page (show_artifact parts); part: its data-pid.
type Version = { n: number; at: number; files: Record<string, string>; turn?: string; note?: string; parts?: PartChange[] }
// starred: when the user starred it (the star shows on every device that connects here).
// protected: when the user locked it, so that it cannot go to Prolifica (protectArtifact). It is
// here and not in artifact.json: agents write artifact.json, and a version of it can go up.
// archived: when the user archived it (archiveArtifact). A new version takes it out of the archive.
type Rec = { created?: ArtifactTouch; edits: ArtifactTouch[]; published?: ArtifactPublished; versions?: Version[]; starred?: number; protected?: number; archived?: number; encryptedOnly?: boolean }
let record: Record<string, Rec> = readSafe(RECORD) ?? {}
// Publishes from before the history was kept: the version that went up is the last one kept before it.
for (const r of Object.values(record)) {
  const p = r.published
  if (!p || p.history) continue
  p.local ??= r.versions?.filter((v) => v.at <= p.at).at(-1)?.n
  if (p.local != null) p.history = [{ version: p.version, local: p.local, at: p.at }]
}
const saveRecord = () => writeSafeQuiet(RECORD, JSON.stringify(record, null, 1), { keep: true })
const recOf = (name: string) => (record[name] ??= { edits: [] })
// The session that last changed it (a show is not a change), for a run of its actions (server/actions.ts).
export const lastSessionOf = (name: string): string | undefined => {
  const r = record[name]
  return r?.edits.filter((e) => !e.show).at(-1)?.sid ?? r?.created?.sid
}

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i
const dirOf = (name: string) => path.join(ARTIFACTS, name)

type Manifest = {
  title?: string; description?: string; short_title?: string; view_name?: string
  /** the Prolifica isle this page came from (not that isle's own parent there). When the page is
   *  that isle pulled down to change it, the same id as isle: publish leaves it out then. */
  parent?: string
  /** the isle this page is, pulled down to change it: its first publish from here is that isle's
   *  next version (when it is yours), not a new page */
  isle?: string
  /** with a parent and a changed page: "same" when it is still the parent's view (adapted or improved),
   *  "new" when it looks or works differently. Prolifica decides from it whether the page is a rebind. */
  view?: 'same' | 'new'
  slots?: Record<string, { kind?: string; description?: string }>
  bindings?: Record<string, string>
  /** the data the bound files were made from (a scraper's export, a download), by file, with
   *  where it came from. It goes up with the page, and the bound data says it was derived from it
   *  (only the slots named, if slots is given), so Prolifica makes it public when the page is. */
  sources?: Record<string, SourceMeta>
}
const SOURCE_METHODS = ['upload', 'bookmarklet', 'extension', 'userscript', 'agent', 'script', 'api', 'manual', 'other']
type SourceMeta = { url?: string; method?: string; collected_at?: string | number; notes?: string; description?: string; slots?: string[] }
function manifest(name: string): Manifest {
  return JSON.parse(fs.readFileSync(path.join(dirOf(name), 'artifact.json'), 'utf8'))
}

// An artifact's files, as they are now or as one version had them. rel: a path inside its folder.
type Source = { name: string; v?: number; read(rel: string): Buffer | null; hash(rel: string): string | undefined; manifest(): Manifest }
function sourceOf(name: string, v?: number): Source | null {
  if (!NAME_RE.test(name) || !fs.existsSync(dirOf(name))) return null
  const dir = dirOf(name)
  if (v == null) return {
    name,
    read: (rel) => { const f = path.resolve(dir, rel); return f.startsWith(dir + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f) : null },
    hash: (rel) => { const f = path.join(dir, rel); return fs.existsSync(f) ? String(Math.round(fs.statSync(f).mtimeMs)) : undefined },
    manifest: () => manifest(name),
  }
  const ver = record[name]?.versions?.find((x) => x.n === v)
  if (!ver) return null
  const read = (rel: string) => { const h = ver.files[path.posix.normalize(rel.split(path.sep).join('/'))]; return h ? fs.readFileSync(path.join(BLOBS, h)) : null }
  return { name, v, read, hash: (rel) => ver.files[rel]?.slice(0, 16), manifest: () => JSON.parse(read('artifact.json')?.toString('utf8') ?? '{}') }
}

// Its files, in the folder and all its subfolders (data/media/...), dot files left out.
// Links are not followed, so a link to a folder above can't loop.
function walk(dir: string, each: (rel: string, abs: string) => void, rel = '') {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) walk(dir, each, r)
    else if (e.isFile()) each(r, path.join(dir, r))
  }
}
function filesOf(dir: string): string[] {
  const out: string[] = []
  walk(dir, (rel) => out.push(rel))
  return out.sort()
}

// The files that are the page, not its data: all but those in data/ and those artifact.json binds.
function pageFiles(name: string, files: Record<string, string>): string {
  let bound: string[] = []
  try { bound = Object.values(manifest(name).bindings ?? {}).map((f) => path.posix.normalize(f)) } catch { /* no artifact.json yet */ }
  return JSON.stringify(Object.entries(files).filter(([rel]) => !rel.startsWith('data/') && !bound.includes(rel)))
}

// What a version says it changed when only its data did, until the agent says it better.
const DATA_NOTE = 'Updates the data'

// Keep what the artifact's files are now as a version, unless the last one is the same. Its number.
// The files update the last version, not make a new one (unless that version went to Prolifica):
// - turn: the session's turn that changed them, when the last version is from the same turn
//   (one turn makes one version);
// - when only the data changed (the page, artifact.json and instructions are the same).
function snapshot(name: string, turn?: string): number {
  const dir = dirOf(name)
  const files: Record<string, string> = {}
  for (const rel of filesOf(dir)) {
    const bytes = fs.readFileSync(path.join(dir, rel))
    const h = sha(bytes)
    if (!fs.existsSync(path.join(BLOBS, h))) fs.writeFileSync(path.join(BLOBS, h), bytes)
    files[rel] = h
  }
  const r = recOf(name)
  const last = r.versions?.at(-1)
  if (last && JSON.stringify(last.files) === JSON.stringify(files)) return last.n
  const sent = r.published?.local === last?.n || r.published?.history?.some((h) => h.local === last?.n)
  const dataOnly = !!last && pageFiles(name, last.files) === pageFiles(name, files)
  if (last && !sent && ((turn && last.turn === turn) || dataOnly)) {
    if (!dataOnly && last.note === DATA_NOTE) delete last.note
    last.files = files
    last.at = Date.now()
    return last.n
  }
  const n = (last?.n ?? 0) + 1
  r.versions = [...(r.versions ?? []), { n, at: Date.now(), files, ...(turn ? { turn } : {}), ...(dataOnly ? { note: DATA_NOTE } : {}) }]
  return n
}

// The latest change to any file in the folder or its subfolders.
function mtimeOf(dir: string): number {
  let t = 0
  walk(dir, (_, abs) => { t = Math.max(t, fs.statSync(abs).mtimeMs) })
  return Math.round(t)
}

// The workspace a session is in now (index.ts sets it), or undefined if Codinger does not know
// the session. An artifact follows its sessions: a session that moves takes it along.
let workspaceOf: (sid: string) => string | undefined = () => undefined
export function artifactWorkspaces(f: (sid: string) => string | undefined) { workspaceOf = f }
// A workspace you removed: the changes made in it count for the workspace its things went to
// (for the touches of sessions that Codinger does not know any more).
export function moveArtifactWorkspace(from: string, to: string) {
  let n = 0
  for (const r of Object.values(record)) for (const t of [...(r.created ? [r.created] : []), ...r.edits]) if (t.ws === from) { t.ws = to; n++ }
  if (n) { saveRecord(); artifactsChanged() }
}
// The workspace an artifact shows in: the one that the session that made it is in now. A session that
// Codinger does not know any more counts for the workspace it was in when it made the artifact.
function workspacesOf(r: Rec): string[] {
  const t = makerOf(r)
  return [(t && (workspaceOf(t.sid) ?? t.ws)) ?? 'main']
}

export function listArtifacts(): Artifact[] {
  const out: Artifact[] = []
  for (const e of fs.readdirSync(ARTIFACTS, { withFileTypes: true })) {
    if (!e.isDirectory() || !NAME_RE.test(e.name) || !fs.existsSync(path.join(dirOf(e.name), 'index.html'))) continue
    const r = record[e.name] ?? { edits: [] }
    const a: Artifact = { name: e.name, title: e.name, mtime: mtimeOf(dirOf(e.name)), created: r.created, edits: r.edits, published: r.published, starred: r.starred, protected: r.protected, encryptedOnly: r.encryptedOnly, archived: r.archived, latest: r.versions?.at(-1)?.n, versions: r.versions?.map(({ n, at, note }) => ({ n, at, ...(note ? { note } : {}) })), workspaces: workspacesOf(r) }
    try { const m = manifest(e.name); a.title = m.title || e.name; a.description = m.description; if (!r.published && m.isle) a.isle = m.isle; if (!r.published && m.parent) a.remix = true } catch (err) { a.error = `artifact.json: ${(err as Error).message}` }
    if (publishing[e.name]) a.publishing = publishing[e.name]
    out.push(a)
  }
  const costs = artifactCosts(out.map(wantOf))
  for (const a of out) { const c = costs.get(a.name); if (c) a.cost = c }
  return out.sort((a, b) => b.mtime - a.mtime)
}

// What artifactcost.ts needs to know of an artifact: the sessions that changed or showed it, and its versions.
const wantOf = (a: Artifact) => ({ name: a.name, sids: [...new Set([...(a.created ? [a.created] : []), ...a.edits].map((t) => t.sid))], versions: a.versions ?? [] })
artifactCostsChanged(() => artifactsChanged())
startArtifactCosts(() => listArtifacts().map(wantOf))

// Star an artifact, or take its star away.
export function starArtifact(name: string, on: boolean) {
  if (!NAME_RE.test(name) || !fs.existsSync(dirOf(name))) throw new Error(`There is no artifact "${name}".`)
  const r = recOf(name)
  if (on) r.starred ??= Date.now()
  else delete r.starred
  saveRecord()
}

export function sealArtifact(name: string, on: boolean) {
  if (!NAME_RE.test(name) || !fs.existsSync(dirOf(name))) throw new Error(`There is no artifact "${name}".`)
  const r = recOf(name)
  if (on) r.encryptedOnly = true
  else delete r.encryptedOnly
  saveRecord()
}

// Give an artifact another title: the user's rename. It goes in artifact.json, so a publish and the
// agents use it too. The file keeps its time, so the rename does not move the artifact up the list.
export function renameArtifact(name: string, title: string) {
  title = title.trim()
  if (!title || title.length > 200) throw new Error('A title has 1 to 200 characters.')
  const file = path.join(dirOf(name), 'artifact.json')
  if (!NAME_RE.test(name) || !fs.existsSync(file)) throw new Error(`There is no artifact "${name}".`)
  const { atime, mtime } = fs.statSync(file)
  const raw = fs.readFileSync(file, 'utf8')
  const m = JSON.parse(raw) as Manifest
  const was = m.title != null ? `"title": ${JSON.stringify(m.title)}` : null
  m.title = title
  // Only the title's text changes, so the file keeps the format the agent gave it. If that text is
  // not there once as such, the whole file is written again (2 spaces, its newline at the end as it was).
  const one = was != null && raw.split(was).length === 2 ? raw.replace(was, () => `"title": ${JSON.stringify(title)}`) : null
  const out = one != null && JSON.stringify(JSON.parse(one)) === JSON.stringify(m) ? one : JSON.stringify(m, null, 2) + (raw.endsWith('\n') ? '\n' : '')
  fs.writeFileSync(file, out)
  fs.utimesSync(file, atime, mtime)
}

// Archive an artifact, or take it out of the archive. An archived one still opens from a link or a
// card, and an agent can still show it; only the Artifacts page's list leaves it out.
export function archiveArtifact(name: string, on: boolean) {
  if (!NAME_RE.test(name) || !fs.existsSync(dirOf(name))) throw new Error(`There is no artifact "${name}".`)
  const r = recOf(name)
  if (on) r.archived ??= Date.now()
  else delete r.archived
  saveRecord()
}

// The artifact a file belongs to, if it is inside one's folder.
function artifactOfPath(file: unknown): string | null {
  if (typeof file !== 'string') return null
  const rel = path.relative(ARTIFACTS, path.resolve(file))
  const name = rel.split(path.sep)[0]
  return !rel.startsWith('..') && !path.isAbsolute(rel) && rel.includes(path.sep) && NAME_RE.test(name) ? name : null
}

// The version it kept.
function touch(name: string, t: ArtifactTouch): number {
  const r = recOf(name)
  const was = r.versions?.at(-1)?.n
  const v = snapshot(name, t.turn != null ? `${t.sid}:${t.turn}` : undefined)
  // An agent works on it again: a new version takes it out of the archive. A show of the
  // version it has, or a change that updates that version, leaves it there.
  if (v !== was) delete r.archived
  t = { ...t, v }
  if (!r.edits.some((e) => t.tool ? e.tool === t.tool : e.sid === t.sid && e.seq === t.seq)) {
    r.created ??= t
    r.edits = [...r.edits, t].slice(-100)
  }
  saveRecord()
  return v
}

// A tool call finished: if it wrote into an artifact's folder, note which session and message did,
// and keep the files as a version.
export function noteTool(tool: string, input: any, t: ArtifactTouch): boolean {
  if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return false
  const name = artifactOfPath(input?.file_path ?? input?.notebook_path)
  if (!name) return false
  touch(name, t)
  return true
}

// ---- the show_artifact tool -------------------------------------------------------

// The summary of artifacts in the prompt. The full rules are in a guide (artifactsGuide,
// server/guides.ts) that the agent reads before it makes or changes an artifact.
export const artifactsPrompt = (guide: string) => `

## Artifacts
When the user wants to see something (a chart, a table to explore, a dashboard, a report over data, a small tool), and whenever you analyse data, make an artifact: a page that Codinger shows in a pane next to this session. Each artifact is a folder in \`${ARTIFACTS}/<name>/\`. Before you make or change an artifact, read this guide: \`${guide}\`. It says which files to write, how the page reads its data, and how to show the artifact. Read it again after a compaction.
`

// The full rules for artifacts, for the guide.
export const artifactsGuide = () => `

## Artifacts
When the user wants to see something (a chart, a table to explore, a dashboard, a report over data, a small tool), and whenever you analyse data, make an artifact: a page that Codinger shows in a pane next to this session. Each artifact is a folder in \`${ARTIFACTS}/<name>/\`, with a short lowercase name with hyphens:
- \`index.html\`: one self-contained page. Use \`<script type="module">\` (top-level await works) and libraries from a CDN (https://esm.sh/..., https://cdn.jsdelivr.net/npm/...). There is no build step.
- \`data/\`: the data, as files (csv, json, md, txt, images). Do not put data in the page. Subfolders are fine (\`data/media/a.jpg\`).
- \`artifact.json\`: \`{"title": "...", "description": "Two to four short sentences on what it shows.", "slots": {"rows": {"kind": "csv", "description": "One row per ...: the columns the page uses"}}, "bindings": {"rows": "data/rows.csv"}}\`. When the page came from an isle on Prolifica, add \`"parent": "<isle id>"\`: the isle you started from, also when you change that isle itself, and not the parent that isle shows on Prolifica (Codinger does not send a parent equal to the isle it updates). When you pulled an isle down to change it (its page, data and instructions), add \`"isle": "<isle id>"\` too: the first Publish from Codinger then makes that isle's next version, not a new page. When you change the page of a parent isle, add \`"view": "same"\` if it is still the same kind of page (adapted to the data, fixed or improved), or \`"view": "new"\` if it now looks or works differently: without it, Prolifica can count a changed page as a new view and put it apart from its family on the map. Do not publish it yourself; the user publishes when ready.
- Source data: copy the data you started from (a scraper's export, a download, a file the user gave you) into \`data/\` as it is, even when no slot uses it, and list it in artifact.json: \`"sources": {"data/source.json": {"url": "...", "method": "...", "collected_at": "...", "notes": "..."}}\` (where it came from; each field optional). \`method\` is one of: upload, bookmarklet, extension, userscript, agent, script, api, manual, other; say more in \`notes\`. It is published with the page, and the bound data says it was made from it, so it goes public when the page does. When a source made only some of the slots' data, add \`"slots": ["..."]\` to it. Do not copy a source as it is when it holds personal details that the page does not use or show (addresses, phone numbers, emails). Keep a copy with those fields removed, or leave the source out of \`data/\` and \`sources\`. A file that the user gave you only to take facts from (an old resume, for example) does not need to be kept at all: take the facts you need from it.
- \`instructions.md\`: instructions for agents about this page, so the next agent does not have to learn it from the HTML. Write them for each artifact. Say which data fields drive the wording, what text is fixed in the page, the limits, and what breaks. Write about the page, not about this data. Update them when you learn something about the page. Keep them under 16 KB: Prolifica refuses more. They are published with the page.

The page reads its data by slot name: \`const rows = await prolifica.data('rows')\` (csv: an array of objects, numbers parsed; json: the parsed value; text and markdown: a string; image: a URL). \`prolifica.dataUrl('rows')\` gives the raw URL. The user can publish an artifact to Prolifica (prolifica.app), where other people run the same page over their own data. So keep what is particular to this data (names, units, dates) in the data, not in the page.
- Make the page work at any width and in light and dark (prefers-color-scheme). Size charts from their container, and draw them again on resize.
- Put \`data-pid="a-stable-name"\` on each chart, card and control.
- After you make or change an artifact, call show_artifact with its name. It shows the page to the user and returns the script errors of the load. Fix them until it loads clean.
- Give show_artifact \`change\` too: what this version changed since the version before, in 3 to 8 words, like "Adds a filter by country" or "Fixes the dark-mode colors". Give it each time you changed something. The version menu shows it, and a publish to Prolifica sends the changes of all versions since the last publish as the note of the new version there. So it can become public: put nothing private in it. When you show the same version again in the same turn, give the change for the whole version, not only the last edit. Leave it out when nothing changed.
- When the page has \`data-pid\` names, give show_artifact \`parts\` too: each part that this version changed, \`[{"part": "legend", "what": "Lists the colors by count"}]\`, with the part's data-pid. Prolifica uses it to follow one part from page to page, so keep the data-pid of a part the same. The same rules apply: the parts of the whole version, and nothing private.
- Codinger keeps one version of an artifact for each of your turns: all your changes in one turn update that version. A change to the data alone (the files in \`data/\` and the files artifact.json binds) does not make a new version: it updates the last one. So the versions are the steps of the page. Keep the data in \`data/\`, not in the page, and do not keep a log or a cache that changes at each run elsewhere in the artifact folder.
- To show an artifact in a message too, write \`![caption](artifact:<name>@<n>)\` on a line of its own, with the version n that show_artifact returned. The message shows a card with the caption: a click opens that version in the preview pane, and a button opens it in a new window. Put the card where the artifact comes up in your message. Do not put its index.html in a message as a markdown image: that copy has no data and no \`prolifica\`.
- To change an artifact, edit it in place, even one another session made: Codinger records which session changed what.
- A page can run a command itself, with no agent turn: for example a Refresh button that runs the script that makes its data. Declare each command in artifact.json: \`"actions": {"refresh": {"title": "Refresh the data", "command": "tools/refresh.sh", "cwd": "~/Projects/x", "args": ["all", "ado"]}}\`. \`args\` lists the only arguments the page can give; \`cwd\` is the artifact's folder when you leave it out. The page calls \`if (prolifica.canRun) { const run = await prolifica.run('refresh', ['ado'], { onUpdate: (r) => ... }) }\`. The promise ends when the command ends: \`{ state: 'done' | 'failed' | 'stopped', changed, summary, code, started, ended }\`; \`onUpdate\` gets \`state: 'running'\` with \`progress\` while it runs. Then load the data again. \`await prolifica.runState('refresh')\` gives the run now, or the last one, or null; a second \`run\` during a run follows that run (\`joined: true\`). The page never sends a command, only the name of an action and arguments from its list. The user allows each action in Codinger before its first run, and again after you change its command, cwd or args. Only Codinger has \`prolifica.run\`: a page on Prolifica or in a tab of its own does not, so keep it working without it. Codinger runs the command as a task of the session beside the page (else the session that last changed the artifact). That session hears of the run only when the command prints a line \`[changed] <one-line summary>\`: then it gets a turn with the summary and the end of the log. A run that fails without that line goes with the session's next message; a run that changes nothing starts no turn. So make the command print \`[changed] ...\` only when the data really changed, and say in instructions.md what an agent must do after a change.
- show_artifact also takes \`url\`, to show a page that a dev server on this machine serves.
`

// What each artifact's page reported from its last load in a browser: script errors,
// failed loads, console.error. A load starts a new list.
const reports = new Map<string, { at: number; lines: string[]; loaded: boolean }>()

export function checkArtifact(name: string): string | null {
  if (!NAME_RE.test(name) || !fs.existsSync(path.join(dirOf(name), 'index.html'))) return `There is no artifact "${name}": make ${path.join(dirOf(name), 'index.html')} first.`
  try {
    const m = manifest(name)
    const missing = Object.entries(m.bindings ?? {}).filter(([, f]) => !f.startsWith('prolifica:') && !fs.existsSync(path.join(dirOf(name), f)))
    if (missing.length) return `artifact.json binds ${missing.map(([s, f]) => `${s} to ${f}`).join(', ')}, but there is no such file.`
  } catch (e) { return `artifact.json could not be read: ${(e as Error).message}` }
  return null
}

// The files Prolifica refuses when they are too big (worker/store.ts there: MAX_INSTRUCTIONS,
// MAX_HTML_BYTES), with what to do. A publish checks them before it sends any data, so that it
// does not fail at its last step, after the upload.
const PROLIFICA_MAX: [file: string, max: number, fix: string][] = [
  ['instructions.md', 16 * 1024, 'Make it shorter: say what an agent cannot see quickly in the page.'],
  ['index.html', 1024 * 1024, 'Keep the data in data/, not in the page.'],
]
export function tooBigForProlifica(name: string, v?: number): string | null {
  const src = sourceOf(name, v)
  for (const [file, max, fix] of PROLIFICA_MAX) {
    const n = src?.read(file)?.length ?? 0
    if (n > max) return `${file} is ${Math.ceil(n / 1024)} KB, and Prolifica takes ${max / 1024} KB at most. ${fix}`
  }
  return null
}

// The version shown. change: what that version changed, from the agent; a later show in the same
// turn says it again for the whole version, so it takes the place of the one before.
export function showArtifact(name: string, t: ArtifactTouch, change?: string, parts?: PartChange[]): number {
  reports.delete(name)
  const v = touch(name, t)
  const ver = record[name]?.versions?.find((x) => x.n === v)
  if (ver && parts?.length) ver.parts = parts
  if (change) noteVersions(name, { [v]: change })
  else if (parts?.length) saveRecord()
  return v
}

// Whether this turn made the version and it does not say what it changed (the first need not).
export function needsNote(name: string, v: number, sid: string, turn?: number): boolean {
  const ver = record[name]?.versions?.find((x) => x.n === v)
  return !!ver && v > 1 && !ver.note && turn != null && ver.turn === `${sid}:${turn}`
}

// Set what versions changed (version number -> a few words). An empty note removes it.
export function noteVersions(name: string, notes: Record<number, string>) {
  const r = record[name]
  if (!r) throw new Error(`There is no artifact "${name}".`)
  for (const [n, text] of Object.entries(notes)) {
    const ver = r.versions?.find((x) => x.n === Number(n))
    if (!ver) continue
    const note = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (note) ver.note = note
    else delete ver.note
  }
  saveRecord()
}

// ![caption](artifact:<name>) in a message, with no @<n>: the version its files are now, so
// the message keeps showing that one. null: no such artifact.
export function artifactVersion(name: string): number | null {
  if (!NAME_RE.test(name) || !fs.existsSync(path.join(dirOf(name), 'index.html'))) return null
  const v = snapshot(name)
  saveRecord()
  return v
}

// After the pane reloads the page: what it reported, or why there is nothing. It waits
// for the load (up to 8 s), then a little more for the module scripts' await.
export async function reportOf(name: string): Promise<string> {
  const until = Date.now() + 8000
  while (!reports.get(name)?.loaded && Date.now() < until) await new Promise((r) => setTimeout(r, 250))
  if (reports.get(name)?.loaded) await new Promise((r) => setTimeout(r, 1500))
  const r = reports.get(name)
  if (!r) return 'No browser loaded it (the user may not have Codinger open), so script errors could not be checked.'
  if (!r.lines.length) return r.loaded ? 'It loaded with no script errors.' : 'It started to load, with no script errors so far.'
  return `It reported:\n${r.lines.slice(0, 30).join('\n')}`
}

// ---- the host ---------------------------------------------------------------------

const KINDS: Record<string, [string, string]> = {
  '.csv': ['csv', 'text/csv'], '.json': ['json', 'application/json'], '.md': ['markdown', 'text/markdown'], '.txt': ['text', 'text/plain'],
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'], '.gif': ['image', 'image/gif'],
  '.webp': ['image', 'image/webp'], '.svg': ['image', 'image/svg+xml'],
}
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', ...Object.fromEntries(Object.entries(KINDS).map(([k, [, t]]) => [k, t])) }
export const typeOf = (f: string) => TYPES[path.extname(f).toLowerCase()] ?? 'application/octet-stream'

// Prolifica's bridge, kept in ~/.codinger/bridge.js. Asked for again at most once an
// hour (a conditional request, so an unchanged one costs nothing); the kept copy
// serves when Prolifica can't be reached.
let bridgeCheck = 0
async function bridge(): Promise<string> {
  let kept: { etag?: string; js: string } | null = null
  try { kept = JSON.parse(fs.readFileSync(BRIDGE + '.json', 'utf8')) } catch { /* none yet */ }
  if (kept && Date.now() - bridgeCheck < 3600_000) return kept.js
  bridgeCheck = Date.now()
  try {
    const r = await fetch(`${ORIGIN}/bridge.js`, { headers: kept?.etag ? { 'if-none-match': kept.etag } : {}, signal: AbortSignal.timeout(5000) })
    if (r.status === 200) {
      kept = { etag: r.headers.get('etag') ?? undefined, js: await r.text() }
      fs.writeFileSync(BRIDGE + '.json', JSON.stringify(kept))
    }
  } catch { /* offline: the kept copy */ }
  return kept?.js ?? `console.error('Codinger could not get the Prolifica bridge from ${ORIGIN}, so prolifica.data() is missing.')`
}

const esc = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

// What the page reports back about itself, for show_artifact (sendBeacon: no CORS needed).
const reporter = (name: string, base: string) => `<script>(()=>{const u='${base}/_report/${name}';const s=(m)=>{try{navigator.sendBeacon(u,JSON.stringify(m))}catch(e){}};s({t:'start'});`
  + `addEventListener('error',(e)=>{const el=e.target;s(el&&el!==window&&(el.src||el.href)?{t:'error',m:'Failed to load '+(el.src||el.href)}:{t:'error',m:String(e.message||e.error),at:e.filename?e.filename+':'+e.lineno:''})},true);`
  + `addEventListener('unhandledrejection',(e)=>s({t:'error',m:String(e.reason&&e.reason.stack||e.reason)}));`
  + `const ce=console.error;console.error=(...a)=>{s({t:'console',m:a.map(String).join(' ')});ce.apply(console,a)};addEventListener('load',()=>s({t:'load'}))})()</script>`

function inject(html: string, tags: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length)
  const doc = /<html(\s[^>]*)?>/i.exec(html)
  if (doc) return html.slice(0, doc.index + doc[0].length) + `<head>${tags}</head>` + html.slice(doc.index + doc[0].length)
  return tags + html
}

// Comments on the page from the preview pane (web/src/frame/notes.ts), after the text anchoring
// it uses, as one script: their types stripped, their imports and exports left out.
const WEB = path.join(import.meta.dirname, '..', 'web', 'src')
let notesJs: { at: number; js: string } | null = null
function notesScript(app: string): string {
  const files = ['vendor/anchor.ts', 'frame/notes.ts'].map((f) => path.join(WEB, f))
  const at = Math.max(...files.map((f) => fs.statSync(f).mtimeMs))
  if (notesJs?.at !== at) notesJs = { at, js: files.map((f) => stripTypeScriptTypes(fs.readFileSync(f, 'utf8'))).join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '') }
  // Only in a frame: a page opened in a tab of its own has no pane to show the cards.
  return `<script>if(parent!==window)(()=>{const CODINGER_APP=${esc(app)};\n${notesJs.js.replace(/<\/script/gi, '<\\/script')}\nstartNotes()})()</script>`
}

// base: the path the pages are under, through web.codinger.app ("/m/<machine>"), else "".
function page(src: Source, app: string, base: string): string {
  const m = src.manifest()
  const bindings: Record<string, unknown> = {}
  for (const [slot, file] of Object.entries(m.bindings ?? {})) {
    const local = !file.startsWith('prolifica:')
    const [kind, contentType] = KINDS[path.extname(file).toLowerCase()] ?? ['text', 'text/plain']
    const declared = m.slots?.[slot]?.kind
    bindings[slot] = { id: local ? file : file.slice(10), path: file, kind: declared && declared !== 'any' ? declared : kind, contentType, hash: local ? src.hash(file) : undefined }
  }
  // isle.id names the folder the bridge fetches data from (/<id>/data/<slot>): "<name>@<version>"
  // for an old version, and under base through web.codinger.app.
  const id = (base ? base.slice(1) + '/' : '') + (src.v == null ? src.name : `${src.name}@${src.v}`)
  const config = { isle: { id, title: m.title ?? src.name, version: src.v ?? 0 }, slots: m.slots ?? {}, bindings, app, origin: '' }
  // Only the page as it is now reports its errors (to show_artifact); an old version is for looking at.
  // A circle drawn with a finger in the frame opens Codinger's command palette (shared/circle.ts).
  const circle = app ? `<script>(${onCircle.toString()})(()=>parent.postMessage({codinger:'palette'},${esc(app)}))</script>` : ''
  const notes = app ? notesScript(app) : ''
  // prolifica.chat(text), after the bridge has made window.prolifica (shared/chat.ts).
  const chat = app ? `<script>(${chatBridge.toString().replace(/<\/script/gi, '<\\/script')})(${esc(app)})</script>` : ''
  // prolifica.run(action, args) (shared/run.ts): only the page as it is now runs the actions of its artifact.json.
  const run = app && src.v == null ? `<script>(${runBridge.toString().replace(/<\/script/gi, '<\\/script')})(${esc(app)})</script>` : ''
  return inject(src.read('index.html')?.toString('utf8') ?? '', `${src.v == null ? reporter(src.name, base) : ''}${circle}${notes}<script>window.__PROLIFICA__=${esc(config)}</script><script src="${base}/bridge.js"></script>${chat}${run}`)
}

// The request is from another machine's own page (server/index.ts, artifactDoor): that page is at a
// local address there, with a port that this machine does not know.
export const DOOR_HEADER = 'x-codinger-door'

// allow: whether a request may see the artifact of that name (a caller through web.codinger.app
// sees only the artifacts of the workspaces shared with it: server/sharing.ts).
export function startHost(port: number, uiOrigins: () => string[], allow: (headers: http.IncomingHttpHeaders, name: string) => boolean = () => true): Promise<number> {
  const hosts = (p: number) => new Set([`127.0.0.1:${p}`, `localhost:${p}`])
  let allowed = hosts(port)
  const server = http.createServer(async (req, res) => {
    // Only this machine's names: a web page can't reach it through a rebound DNS name.
    if (!allowed.has(req.headers.host ?? '')) { res.writeHead(403).end(); return }
    const url = new URL(req.url ?? '/', 'http://x')
    // Through web.codinger.app (server/remote.ts): the pages are at artifacts.codinger.app/m/<machine>/.
    const at = String(req.headers['x-codinger-base'] ?? '')
    const prefix = /^\/m\/[a-z0-9-]{1,40}$/.test(at) ? at : ''
    const base = { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
    const [, first, ...rest] = url.pathname.split('/').map((p) => { try { return decodeURIComponent(p) } catch { return '' } })
    try {
      if (url.pathname === '/bridge.js') { res.writeHead(200, { ...base, 'content-type': 'text/javascript' }).end(await bridge()); return }
      if (first === '_report' && req.method === 'POST' && NAME_RE.test(rest[0] ?? '')) {
        let s = ''
        for await (const c of req) { s += c; if (s.length > 20_000) break }
        const m = JSON.parse(s)
        if (m.t === 'start') reports.set(rest[0], { at: Date.now(), lines: [], loaded: false })
        const r = reports.get(rest[0])
        if (r && m.t === 'load') r.loaded = true
        else if (r && m.m && r.lines.length < 50) r.lines.push(`${m.t === 'console' ? 'console.error' : 'error'}: ${String(m.m).slice(0, 600)}${m.at ? ` (${m.at})` : ''}`)
        res.writeHead(204).end()
        return
      }
      // "<name>" is the artifact as it is now; "<name>@3" its version 3.
      const [name, v] = (first ?? '').split('@')
      const src = sourceOf(name, v ? Number(v) : undefined)
      if (!src || !allow(req.headers, name)) { res.writeHead(404, base).end('No such artifact'); return }
      if (!rest.length) { res.writeHead(301, { location: `${prefix}/${encodeURIComponent(first)}/${url.search}` }).end(); return }
      if (rest.length === 1 && rest[0] === '') {
        // The pane says which window holds it, so the bridge's messages go there and nowhere else.
        const app = url.searchParams.get('app') ?? ''
        res.writeHead(200, { ...base, 'content-type': 'text/html; charset=utf-8' }).end(page(src, uiOrigins().includes(app) || (req.headers[DOOR_HEADER] && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(app)) ? app : uiOrigins()[0], prefix))
        return
      }
      const cors = { 'access-control-allow-origin': '*' }
      // What prolifica.data(slot) fetches: the bound file, or the dataset on Prolifica it names.
      let rel = rest.join('/')
      if (rest[0] === 'data' && rest.length === 2) {
        const file = src.manifest().bindings?.[rest[1]]
        if (file?.startsWith('prolifica:')) {
          const r = await call(`/api/data/${encodeURIComponent(file.slice(10))}/raw`).catch((e) => { throw Object.assign(e, { status: 502 }) })
          res.writeHead(200, { ...base, ...cors, 'content-type': typeof r === 'string' ? 'text/plain; charset=utf-8' : 'application/json' }).end(typeof r === 'string' ? r : JSON.stringify(r))
          return
        }
        if (file) rel = file
      }
      const bytes = src.read(rel)
      if (!bytes) { res.writeHead(404, { ...base, ...cors }).end('No such file'); return }
      res.writeHead(200, { ...base, ...cors, 'content-type': typeOf(rel) }).end(bytes)
    } catch (e) {
      if (!res.headersSent) res.writeHead((e as { status?: number }).status ?? 500, base).end((e as Error).message)
    }
  })
  return new Promise((resolve) => {
    server.once('error', () => server.listen(0, '127.0.0.1'))   // the port is taken: any free one
    server.on('listening', () => { const p = (server.address() as { port: number }).port; allowed = hosts(p); resolve(p) })
    server.listen(port, '127.0.0.1')
  })
}

// Something about the artifacts changed: tell the listener once, a moment later.
let listener = () => {}
let timer: NodeJS.Timeout | null = null
export function artifactsChanged() {
  if (!timer) timer = setTimeout(() => { timer = null; listener() }, 200)
}

// Calls back when anything under the artifacts folder changes, or artifactsChanged() is called.
export function watchArtifacts(changed: () => void) {
  listener = changed
  try { fs.watch(ARTIFACTS, { recursive: true }, artifactsChanged) } catch { /* no recursive watch here: the list updates on tool calls */ }
}

// ---- publishing -------------------------------------------------------------------

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

// What changed on Prolifica since the last publish, by hand or by an agent there: a squash
// renumbers the versions, and a slot can show other data now. The record takes the page's
// version from there. For each data file: the datasets that may hold it there now (the one it
// went up as, then the ones its slots show), for send() to look in before it sends it again.
// since: the dataset went up then, so unless it changed after, it holds what went up.
type Where = Record<string, { id: string; since?: number }[]>
async function sync(p: ArtifactPublished, m: Manifest): Promise<Where> {
  const there = await call(`/api/isles/${encodeURIComponent(p.id)}`).then((j) => j?.isle ?? j).catch(() => null)
  const where: Where = {}
  for (const [file, d] of Object.entries(p.data)) where[file] = [{ id: d.id, since: p.at }]
  if (!there) return where   // deleted there, or not reachable: publish() finds out
  if (typeof there.version === 'number' && there.version !== p.version) renumber(p, there.version)
  for (const [slot, file] of Object.entries(m.bindings ?? {})) {
    const id = there.bindings?.[slot]?.id
    if (typeof id !== 'string' || file.startsWith('prolifica:') || where[file]?.some((w) => w.id === id)) continue
    ;(where[file] ??= []).push({ id })
  }
  return where
}

// The page's latest version there is v: after a squash there, versions past it are gone.
function renumber(p: ArtifactPublished, v: number) {
  for (const h of p.history ?? []) h.version = Math.min(h.version, v)
  p.version = v
}

// JSON that says the same, whatever its spacing or the order of its keys: Prolifica writes JSON
// again in its own way when it is edited there.
const canon = (b: Buffer) => JSON.stringify(JSON.parse(b.toString('utf8')), (_, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([k], [l]) => (k < l ? -1 : k > l ? 1 : 0))) : x)

// The dataset among these that holds this file as it is now, if one does: the same bytes, or
// for JSON the same data. Only one that may hold it is downloaded to compare.
async function holding(cands: Where[string], b: Buffer, hash: string, json: boolean): Promise<{ id: string; path?: string } | null> {
  let mine: string | undefined
  for (const { id, since } of cands) {
    try {
      const meta = await call(`/api/data/${encodeURIComponent(id)}`).then((j) => j?.data ?? j)
      if (since && !(meta?.updatedAt > since)) continue
      if (!json && meta?.size !== b.length) continue
      const there = await bytesThere(`/api/data/${encodeURIComponent(id)}/raw`)
      if (sha(there) === hash || (json && canon(there) === (mine ??= canon(b)))) return { id, path: meta.path }
    } catch { /* gone, not readable, or not JSON after all: send it */ }
  }
  return null
}

// Run each on its item, at most n at a time. After the first error no new one starts, and that
// error is thrown when the ones that run have ended.
async function pool<T>(items: T[], n: number, each: (x: T) => Promise<void>) {
  const queue = [...items]
  let failed = null as { e: unknown } | null
  const worker = async () => {
    for (let x; !failed && (x = queue.shift()) !== undefined;) {
      try { await each(x) } catch (e) { failed ??= { e } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  if (failed) throw failed.e
}

// The calls to Prolifica that a publish makes at once.
const AT_ONCE = 6

// The publishes that run, and those that ended until the user closes their notice (forget).
const publishing: Record<string, ArtifactPublishing> = {}

// Start a publish and return at once: the page follows it in the artifact's publishing.
// pictures: called after it when the user asked for pictures of the changes; the session that takes them.
export function startPublish(name: string, opts: Parameters<typeof publish>[1], pictures?: (w: PicturesWanted) => string | undefined) {
  if (publishing[name] && !publishing[name].done && !publishing[name].error) throw new Error(`${name} is publishing already.`)
  refuseProtected(name)
  const p: ArtifactPublishing = publishing[name] = { at: Date.now(), step: 'Starting', n: 0, of: 1 }
  const step = (text: string, n = p.n, of = p.of) => { Object.assign(p, { step: text, n, of }); artifactsChanged() }
  publish(name, opts, step)
    .then(({ published, madePublic }) => {
      p.done = { version: published.version, url: published.url, madePublic }
      try { const w = pictures && picturesWanted(name); if (w) p.done.pictures = pictures(w) }
      catch (e) { console.error(`[artifacts] no session for the pictures of ${name}: ${(e as Error).message}`) }
      step(`Published as v${published.version}`, p.of)
      // A success hides by itself; an error stays until the user closes it.
      setTimeout(() => { if (publishing[name] === p) forgetPublish(name) }, 15_000)
    })
    .catch((e) => { p.error = (e as Error).message; artifactsChanged() })
}

export function forgetPublish(name: string) {
  if (publishing[name]?.done || publishing[name]?.error) { delete publishing[name]; artifactsChanged() }
}

// Send an artifact to Prolifica, as it is now or one of its versions (v): each data file
// that changed since the last time, then the page. The first publish makes a new page
// there; each later one a new version of it. A data file that changed goes up under a
// new name, so the page's earlier versions there keep showing the data they had.
// replace: the new version takes the place of the last one there (a squash of the two).
// note: for the version history there; without one, what the versions here changed (publishNote).
// step: what it does now, as n of the steps it has.
export async function publish(name: string, opts: { visibility?: Visibility; note?: string; v?: number; replace?: boolean; pictures?: boolean }, step: (text: string, n?: number, of?: number) => void = () => {}): Promise<{ published: ArtifactPublished; madePublic: string[] }> {
  if (checkArtifact(name)) throw new Error(checkArtifact(name)!)
  refuseProtected(name)
  step('Saving a version here')
  const local = opts.v ?? snapshot(name)
  saveRecord()
  const src = sourceOf(name, local)
  if (!src) throw new Error(`There is no version ${local} of ${name}.`)
  const big = tooBigForProlifica(name, local)
  if (big) throw new Error(big)
  const m = src.manifest()
  const r = recOf(name)
  // Pulled down from an isle and not published from here yet: carry on from the isle as it is there.
  // The bar moves by bytes sent: each data file by its size, the page by its HTML and
  // instructions. A call that sends little counts as TRIP bytes, so its wait shows too.
  const TRIP = 20_000
  const files = [...new Set([...Object.keys(m.sources ?? {}), ...Object.values(m.bindings ?? {}).filter((f) => !f.startsWith('prolifica:'))])]
  const bytesOf = new Map(files.map((f) => [f, src.read(f)]))
  const pageBytes = (src.read('index.html')?.length ?? 0) + (src.read('instructions.md')?.length ?? 0)
  const looks = !!(r.published || m.isle)
  const of = (looks ? TRIP : 0) + files.reduce((t, f) => t + TRIP + (bytesOf.get(f)?.length ?? 0), 0) + TRIP + pageBytes + (opts.replace && looks ? TRIP : 0)
  let n = 0
  const mb = (b: number) => b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`
  if (looks) { step('Looking at the page on Prolifica', 0, of); n += TRIP }
  const adopted = !r.published && m.isle ? await adopt(m.isle) : null
  const before = r.published ?? adopted ?? undefined
  const where = before ? await sync(before, m) : {}
  const next = before ? before.version + 1 : 1
  const data: ArtifactPublished['data'] = {}
  // Each file once: a source first, with its description, then each bound file. A file that is
  // bound twice, or a source that is bound too, goes up once.
  const sources = Object.entries(m.sources ?? {})
  const jobs = new Map<string, string | undefined>()
  for (const [file, s] of sources) if (!jobs.has(file)) jobs.set(file, s.description ?? `The source data of "${m.title ?? name}", as it was collected.`)
  for (const [slot, file] of Object.entries(m.bindings ?? {})) if (!file.startsWith('prolifica:') && !jobs.has(file)) jobs.set(file, m.slots?.[slot]?.description)
  for (const file of jobs.keys()) {
    const bytes = bytesOf.get(file)
    if (!bytes) throw new Error(`Version ${local} has no ${file}.`)
    if (bytes.length > 20 * 1024 * 1024) throw new Error(`${file} is ${(bytes.length / 1048576).toFixed(1)} MB; Prolifica takes files of up to 20 MB.`)
  }
  // The files go up AT_ONCE at a time. The bar moves by the bytes of each that went out, and
  // the step counts the files that Prolifica has saved.
  const base = n
  const moved = new Map<string, number>()
  const total = [...jobs.keys()].reduce((t, f) => t + bytesOf.get(f)!.length, 0)
  let saved = 0
  const tell = () => {
    let k = 0, out = 0
    for (const [f, x] of moved) { k += x; out += Math.max(0, Math.min(x - TRIP / 2, bytesOf.get(f)!.length)) }
    const left = out < total ? `, ${mb(out)} of ${mb(total)} sent` : saved < jobs.size ? '; Prolifica is saving the rest' : ''
    step(`Data: ${saved} of ${jobs.size} ${jobs.size === 1 ? 'file' : 'files'} saved${left}`, base + k, of)
  }
  n += [...jobs.keys()].reduce((t, f) => t + TRIP + bytesOf.get(f)!.length, 0)
  // Send one file, unless it went up as it is already. Its dataset id. It keeps its path under
  // data/ there, in a folder named after the artifact: data/media/a.jpg is <name>/media/a.jpg.
  const sentOf: Record<string, { id: string; sent: boolean }> = {}
  const send = async (file: string, description?: string): Promise<{ id: string; sent: boolean }> => {
    const bytes = bytesOf.get(file)!
    const hash = sha(bytes)
    const prev = before?.data[file]
    if (prev?.sha === hash) { data[file] = { ...prev }; return { id: prev.id, sent: false } }
    // Already there as it is now, changed in place or bound there since: no second copy.
    const held = await holding(where[file] ?? [], bytes, hash, /\.json$/i.test(file))
    if (held) {
      data[file] = held.id === prev?.id ? { ...prev, sha: hash } : { sha: hash, id: held.id, path: held.path }
      return { id: held.id, sent: held.id !== prev?.id }
    }
    const sub = path.posix.normalize(file).replace(/^data\//, ''), ext = path.posix.extname(sub)
    const dpath = `${name}/${prev ? `${sub.slice(0, sub.length - ext.length)}.v${next}${ext}` : sub}`
    const q = new URLSearchParams({ path: dpath })
    if (description) q.set('description', description)
    const ds = await call(`/api/data?${q}`, { method: 'POST', headers: { 'content-type': typeOf(file) }, body: new Uint8Array(bytes) }, (k) => { moved.set(file, TRIP / 2 + k); tell() })
    data[file] = { sha: hash, id: ds.id, path: dpath }
    return { id: ds.id as string, sent: true }
  }
  tell()
  await pool([...jobs], AT_ONCE, async ([file, description]) => {
    sentOf[file] = await send(file, description)
    moved.set(file, TRIP + bytesOf.get(file)!.length); saved++; tell()
  })
  // The source data says where it came from, so the bound data can say it was made from it.
  const sourceIds: Record<string, string> = {}
  for (const [file, s] of sources) {
    const { id, sent } = sentOf[file]
    sourceIds[file] = id
    data[file].source = true
    // Prolifica takes only a fixed set of methods: a free-text method goes to the notes, as "other".
    const known = s.method == null || SOURCE_METHODS.includes(s.method)
    const notes = known ? s.notes : [s.method, s.notes].filter(Boolean).join(' ')
    const prov = { url: s.url, method: known ? s.method : 'other', collectedAt: s.collected_at, notes }
    if (!Object.values(prov).some((x) => x != null)) continue
    const said = JSON.stringify({ source: prov })
    if (!sent && before?.data[file]?.said === said) continue
    await call(`/api/data/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: said })
    data[file].said = said
  }
  const auto = publishNote({ versions: r.versions, published: before, isle: m.isle, remix: !!m.parent }, local, opts.replace)
  const note = opts.note?.trim() ?? auto.text
  const bindings: Record<string, string> = {}
  for (const [slot, file] of Object.entries(m.bindings ?? {})) bindings[slot] = file.startsWith('prolifica:') ? file.slice(10) : sentOf[file].id
  // Data Prolifica made public along the way: a page that is public already shows the bound data,
  // so the sources go public as soon as it says it was made from them.
  const madePublic: { path?: string; id: string }[] = []
  // What each bound file was made from. Set again when that changed; Prolifica keeps it apart from the file.
  const froms = [...new Map(Object.entries(m.bindings ?? {}).flatMap(([slot, file]) => {
    if (file.startsWith('prolifica:') || file in sourceIds) return []
    const from = sources.filter(([f, s]) => f !== file && (!s.slots || s.slots.includes(slot))).map(([f]) => sourceIds[f]).sort()
    return !from.length || JSON.stringify(data[file].from ?? []) === JSON.stringify(from) ? [] : [[file, from] as const]
  }))]
  if (froms.length) step(`Saying what the data was made from`, n, of)
  await pool(froms, AT_ONCE, async ([file, from]) => {
    const ds = await call(`/api/data/${encodeURIComponent(data[file].id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ derived_from: from }) })
    madePublic.push(...(ds?.madePublic ?? []))
    // A Prolifica that does not take derived_from yet: it is tried again on the next publish.
    if (Array.isArray(ds?.derivedFrom) && from.every((id) => ds.derivedFrom.some((d: { id: string }) => d.id === id))) data[file].from = from
  })
  const visibility = opts.visibility ?? before?.visibility ?? 'public'
  // The same page over the same data makes no new version there, and changes sent with it would take
  // the place of the ones that version has: then none go.
  const was = before?.local != null ? sourceOf(name, before.local) : null
  const wasM = was?.manifest()
  const same = !!was && !!before && was.read('index.html')?.equals(src.read('index.html') ?? Buffer.alloc(0)) &&
    JSON.stringify([wasM?.slots ?? {}, wasM?.bindings ?? {}]) === JSON.stringify([m.slots ?? {}, m.bindings ?? {}]) &&
    Object.values(m.bindings ?? {}).every((f) => f.startsWith('prolifica:') || data[f].id === before.data[f]?.id)
  // Prolifica takes 40. A replace sends only the new ones: the squash keeps those of the replaced version.
  const changes = same ? [] : unpublished(r.versions, before, local).flatMap((x) => x.parts ?? []).slice(-40)
  const body = (id?: string) => JSON.stringify({
    id, html: src.read('index.html')?.toString('utf8') ?? '', title: m.title ?? name, description: m.description,
    shortTitle: m.short_title, viewName: m.view_name, view: m.view === 'same' || m.view === 'new' ? m.view : undefined,
    slots: m.slots ?? {}, bindings, visibility, note: note || undefined, changes: changes.length ? changes : undefined,
    // an isle is never its own parent: when this updates the isle it came from, there is none to send
    parent: [m.parent, m.isle].find((x) => x && x !== id), instructions: src.read('instructions.md')?.toString('utf8'),
  })
  // Locked while its data went up: the page does not go.
  refuseProtected(name)
  step('Sending the page', n, of); n += TRIP + pageBytes
  const post = (id?: string) => call('/api/isles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body(id) })
  // Deleted on Prolifica since: publish it as a new page.
  const out = await post(before?.id).catch((e) => { if (before?.id && e.status === 404) return post(); throw e })
  const ids = Object.values(data).map((d) => d.id)
  const earlier = out.isle.id === before?.id ? before?.history ?? (before ? [{ version: before.version, local: before.local ?? 0, at: before.at }] : []) : []
  // The same page and data as the last version: Prolifica changes that version in place (its
  // title, description, instructions) and makes no new one, so there is nothing to squash.
  const inPlace = !!before && out.isle.id === before.id && out.isle.version === before.version
  // What the version history there says for this version, kept for a later replace.
  let noted: string | undefined = inPlace ? before?.history?.at(-1)?.note : note
  let history: NonNullable<ArtifactPublished['history']> = [...earlier.map((h) => ({ ...h, data: h.data ?? (h.version === before?.version ? Object.values(before.data).map((d) => d.id) : undefined) })).filter((h) => !inPlace || h.version !== before.version), { version: out.isle.version, local, at: Date.now(), data: ids }]
  if (inPlace && opts.replace && note) {
    noted = auto.onto ? [...new Set([await noteThere(before.id, before.version), note])].filter(Boolean).join(' · ') : note
    out.isle = (await call(`/api/isles/${encodeURIComponent(before.id)}/versions/${before.version}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: noted }) })).isle ?? out.isle
  }
  if (opts.replace && before && out.isle.id === before.id && !inPlace) {
    step(`Replacing v${before.version}`, n, of); n += TRIP
    // With no note given, Prolifica joins those of the two versions.
    const sq = await call(`/api/isles/${encodeURIComponent(before.id)}/squash`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: before.version, to: out.isle.version, note: auto.onto ? undefined : note || null }) })
    out.isle = sq.isle
    if (auto.onto) noted = await noteThere(before.id, sq.isle.version).catch(() => undefined)
    history = [...history.slice(0, -2), { version: sq.isle.version, local, at: Date.now(), data: ids }]
    // The replaced version's data that changed: deleted when no version left uses it (Prolifica
    // refuses when another page shows it, and then it stays), and the new file takes its name.
    // An earlier version with no record of its data might use it: then it stays too.
    const known = history.every((h) => h.data)
    for (const [file, d] of Object.entries(data)) {
      const old = before.data[file]
      if (!known || !old || old.id === d.id || history.some((h) => h.data!.includes(old.id))) continue
      try {
        await call(`/api/data/${encodeURIComponent(old.id)}`, { method: 'DELETE' })
        if (old.path) { await call(`/api/data/${encodeURIComponent(d.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: old.path }) }); d.path = old.path }
      } catch { /* still shown somewhere: it stays */ }
    }
  }
  if (noted !== undefined) history.at(-1)!.note = noted
  // The parts that version names there now. A replace keeps those of the replaced version, which
  // Codinger knows from a record with parts; one with no note is from before it sent any.
  const prior = before?.history?.at(-1), priorParts = prior?.parts ?? (prior && prior.note === undefined ? [] : undefined)
  const named = inPlace ? changes.length ? changes : priorParts : opts.replace && before && out.isle.id === before.id ? priorParts && [...priorParts, ...changes] : changes
  if (named) history.at(-1)!.parts = named
  // The page did not change there: nothing new to take pictures of.
  if (opts.pictures && !inPlace) history.at(-1)!.pictures = true
  r.published = { id: out.isle.id, url: `${ORIGIN}/i/${out.isle.id}`, version: out.isle.version, at: Date.now(), mtime: mtimeOf(dirOf(name)), visibility, data, local, history }
  saveRecord()
  return { published: r.published, madePublic: [...new Set([...madePublic, ...(out.madePublic ?? [])].map((d: { path?: string; id: string }) => d.path ?? d.id))] }
}

// ---- pictures of the changed parts (server/featurepictures.ts) ----

// The name of a part as Prolifica keeps it.
export const partKey = (s: string) => s.trim().toLowerCase().replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60)

// canName: a part that the version does not name yet can be added to it.
export type PicturesWanted = { name: string; title: string; url: string; version: number; local: number; note?: string; parts: PartChange[]; canName: boolean }
export type PictureIn = { part: string; what?: string; light?: Buffer; dark?: Buffer }

// What to take pictures of after the publish that just ended, when the user asked for them.
function picturesWanted(name: string): PicturesWanted | null {
  const p = record[name]?.published, h = p?.history?.at(-1)
  if (!p || !h?.pictures) return null
  const own = record[name]?.versions?.find((x) => x.n === h.local)?.parts
  const parts = [...new Map((h.parts ?? own ?? []).map((x) => [partKey(x.part), x])).values()]
  return { name, title: sourceOf(name, h.local)?.manifest().title ?? name, url: p.url, version: p.version, local: h.local, note: h.note, parts, canName: !!h.parts }
}

// Send pictures of parts of one version that went up (local: its version here). Only when the user
// asked for them at its publish. A part it does not name there yet is added to what it changed.
export async function sendPictures(name: string, local: number, pics: PictureIn[]): Promise<string[]> {
  refuseProtected(name)
  const p = record[name]?.published, h = p?.history?.findLast((x) => x.local === local)
  if (!p || !h?.pictures) throw new Error(`The user did not ask for pictures of version ${local} of ${name}. They choose that in the Publish menu.`)
  const isle = `/api/isles/${encodeURIComponent(p.id)}`
  const has = new Set(h.parts?.map((x) => partKey(x.part)))
  const add = pics.filter((x) => !has.has(partKey(x.part)))
  if (add.length && h.parts) {
    const no = add.find((x) => !x.what)
    if (no) throw new Error(`The published version does not name the part "${no.part}". It names ${[...has].join(', ') || 'none'}. Use one of these, or give what: what changed in it.`)
    // Only the latest version there can change in place.
    if (h.version !== p.version) throw new Error(`A newer version went up since, so the part "${add[0].part}" cannot be added to this one.`)
    const there = await call(isle).then((j) => j?.isle ?? j)
    if (there?.version !== h.version) throw new Error('The page changed on Prolifica since this publish, so no part can be added.')
    const parts = [...h.parts, ...add.map((x) => ({ part: x.part, what: x.what! }))]
    if (parts.length > 40) throw new Error('A version names at most 40 parts.')
    // With no page and no data, this changes only the list.
    await call('/api/isles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: p.id, changes: parts }) })
    h.parts = parts
    saveRecord()
  }
  const sent: string[] = []
  for (const x of pics) for (const [mode, b] of [['light', x.light], ['dark', x.dark]] as const) {
    if (!b) continue
    await call(`${isle}/versions/${h.version}/features/${encodeURIComponent(partKey(x.part))}${mode === 'dark' ? '?dark' : ''}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(b) })
    sent.push(`${partKey(x.part)} (${mode})`)
  }
  return sent
}

// What the version history on Prolifica says for one version of a page.
async function noteThere(id: string, version: number): Promise<string> {
  const all = await call(`/api/isles/${encodeURIComponent(id)}/versions`)
  return all.find((x: { version: number; note: string | null }) => x.version === version)?.note ?? ''
}

// The record of an isle pulled down from Prolifica, as if it had gone up from here: the next
// publish is its next version, keeps its visibility, and finds its data there (sync, by the
// slots) so data that did not change is not sent again. Null when it is gone or someone else's:
// then the publish makes a new page, with the isle as its parent.
async function adopt(id: string): Promise<ArtifactPublished | null> {
  const there = await call(`/api/isles/${encodeURIComponent(id)}`).then((j) => j?.isle ?? j).catch(() => null)
  const me = prolificaState()?.handle
  if (!there || typeof there.version !== 'number' || !me || there.owner?.handle !== me) return null
  return { id, url: `${ORIGIN}/i/${id}`, version: there.version, at: 0, mtime: 0, visibility: there.visibility ?? 'public', data: {}, history: [] }
}

// Change who can see the page on Prolifica, with no new version: what goes up is there already.
// Its data goes public with it when it was private (Prolifica does that, but does not say so here).
export async function setVisibility(name: string, visibility: Visibility): Promise<{ published: ArtifactPublished; madePublic: string[] }> {
  const p = recOf(name).published
  if (!p) throw new Error(`${name} is not on Prolifica.`)
  if (visibility !== 'private') refuseProtected(name)
  await call(`/api/isles/${encodeURIComponent(p.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visibility }) })
  const madePublic = p.visibility === 'private' && visibility !== 'private' ? Object.values(p.data).map((d) => d.path ?? d.id) : []
  p.visibility = visibility
  saveRecord()
  return { published: p, madePublic }
}

// ---- protecting -------------------------------------------------------------------

export const isProtected = (name: string) => !!record[name]?.protected
function refuseProtected(name: string) {
  if (record[name]?.protected) throw new Error(`${name} is protected: it holds private data, and it cannot be published to Prolifica. Only the user can unlock it, in the Publish menu of its pane.`)
}

// Lock an artifact so that nothing publishes it to Prolifica, or unlock it. It locks at once.
// purge: then delete what went up before: the page there with all its versions, and each data
// file it showed. Prolifica keeps a data file that another page shows (kept); deleting the page
// makes such a file private again, unless that other page is public.
export async function protectArtifact(name: string, on: boolean, purge = false): Promise<{ removed?: { page: boolean; data: number; kept: string[] } }> {
  if (!NAME_RE.test(name) || !fs.existsSync(dirOf(name))) throw new Error(`There is no artifact "${name}".`)
  const r = recOf(name)
  if (!on) delete r.protected
  else r.protected ??= Date.now()
  saveRecord(); artifactsChanged()
  const p = r.published
  if (!on || !purge || !p) return {}
  let page = true
  try { await call(`/api/isles/${encodeURIComponent(p.id)}`, { method: 'DELETE' }) }
  catch (e) { if ((e as { status?: number }).status === 404) page = false; else throw e }
  const files = new Map<string, string>()
  for (const d of Object.values(p.data)) files.set(d.id, d.path ?? d.id)
  for (const h of p.history ?? []) for (const id of h.data ?? []) if (!files.has(id)) files.set(id, id)
  const kept: string[] = []
  let data = 0
  await pool([...files], AT_ONCE, async ([id, label]) => {
    try { await call(`/api/data/${encodeURIComponent(id)}`, { method: 'DELETE' }); data++ }
    catch (e) { if ((e as { status?: number }).status !== 404) kept.push(label) }
  })
  delete r.published
  saveRecord(); artifactsChanged()
  return { removed: { page, data, kept } }
}
