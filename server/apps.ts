// Local apps (shared/apps.ts): a session asks with open_app to open one port of this machine to you,
// and you say yes on a block in the session. Then your browsers and your other machines get that port,
// through the hub or this machine's own page, each app at a web address of its own.
//
// What keeps the rest of the machine closed:
// - Only an app that you opened answers, and only on its port. Codinger's own ports never do.
// - The program on the port must be the one that you saw when you said yes, or the one that the app's own
//   start command put there; else the app closes.
// - GET and HEAD only, unless the block said that it can change data.
// - A caller who cannot see the session cannot see its app.
// - The answer may show only in a frame of Codinger's page (frame-ancestors).
// An open app stays open when its session is archived, until you close it. You can open a closed one again:
// the page shows what the block showed, and the same program must be on the port, or none.
//
// An app can have a start command, which the block shows, and your Open allows. When nothing listens on the
// port, the page can start it: Codinger runs the command as a task of the session, with no agent turn.
// The page can also stop the app's program (stopApp). The app stays open, and in the list.
//
// The app sees a request from this machine: Host is localhost:<port>.

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { APP_ID, appError, canReopen, sameApp, type AppStart, type AppStatus, type LocalApp } from '../shared/apps.ts'
import { REQ_HEADERS, RES_HEADERS } from '../shared/remote.ts'
import type { SessionMeta } from '../shared/types.ts'
import type { Tool } from './mcp.ts'
import { expandHome } from './store.ts'
import { allTasks, startTask, stopTask, tailLines, taskOf } from './tasks.ts'

type Ctx = {
  metas(): SessionMeta[]
  meta(id: string): SessionMeta | undefined
  ownPorts(): number[]
  frames(): string[]        // the origins of Codinger's pages
  changed(): void           // the sessions, and the hub's list of open apps
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  note(id: string, text: string): void
  show(sid: string, id: string): void
}
let ctx: Ctx
export const startApps = (c: Ctx) => { ctx = c }

export function appOf(id: string): { app: LocalApp; meta: SessionMeta } | null {
  if (!APP_ID.test(id)) return null
  for (const meta of ctx.metas()) { const app = meta.apps?.find((a) => a.id === id); if (app) return { app, meta } }
  return null
}
export const openApps = () => ctx.metas().flatMap((m) => (m.apps ?? []).filter((a) => a.state === 'open').map((a) => a.id)).slice(0, 80)

// ---- the program on a port -------------------------------------------------------------------

const run = (cmd: string, args: string[]) => new Promise<string>((ok) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (_e, out) => ok(String(out ?? ''))))
// Its command line; '' when this machine does not say.
const programOn = async (port: number) => (await holderOf(port)).program
async function holderOf(port: number): Promise<{ pid: number; program: string }> {
  if (process.platform === 'win32') {
    const ps = `$p=(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if($p){"$p"; (Get-CimInstance Win32_Process -Filter "ProcessId=$p").CommandLine}`
    const [pid, ...line] = (await run('powershell', ['-NoProfile', '-Command', ps])).trim().split('\n')
    return { pid: Number(pid) || 0, program: line.join('\n').trim().slice(0, 300) }
  }
  const pid = /^p(\d+)$/m.exec(await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']))?.[1]
  return { pid: Number(pid) || 0, program: pid ? (await run('ps', ['-p', pid, '-o', 'command='])).trim().slice(0, 300) : '' }
}
const seen = new Map<number, { at: number; program: Promise<string> }>()
const programNow = (port: number) => {
  const c = seen.get(port)
  if (c && Date.now() - c.at < 5000) return c.program
  const program = programOn(port)
  seen.set(port, { at: Date.now(), program })
  return program
}

// If this program may use the app's port. The first one there after a start, while the start's task runs,
// is the app's from then on.
export function programFits(a: LocalApp, now: string, taskRuns: boolean): boolean {
  if (!now || !a.program) return true
  if (now === a.program || now === a.startedAs) { delete a.adopt; return true }
  if (!a.adopt || !taskRuns) return false
  a.startedAs = now
  delete a.adopt
  return true
}
const taskRuns = (a: LocalApp) => { const t = a.task ? taskOf(a.task) : undefined; return !!t && !t.ended }
async function checkProgram(m: SessionMeta, a: LocalApp): Promise<boolean> {
  const now = await programNow(a.port), was = a.startedAs
  if (a.state !== 'open') return false
  if (!programFits(a, now, taskRuns(a))) { close(m, a, 'Another program uses its port now'); return false }
  if (a.startedAs !== was) ctx.changed()
  return true
}

// ---- if it runs, and its start -----------------------------------------------------------------

const listens = (port: number) => new Promise<boolean>((ok) => {
  const s = net.connect({ host: 'localhost', port, autoSelectFamily: true })
  const end = (yes: boolean) => { s.destroy(); ok(yes) }
  s.setTimeout(3000, () => end(false))
  s.on('connect', () => end(true)); s.on('error', () => end(false))
})

// The lines that startTask puts at the start of a log.
const HEAD = /^# codinger task [^\n]*\n# in [^\n]*\n\$ [^]*?\n\n/

export async function appStatus(m: SessionMeta, a: LocalApp): Promise<AppStatus> {
  const running = await listens(a.port)
  // The program of a start, as soon as it is there: a later one on the port is another program.
  if (running && a.adopt) await checkProgram(m, a)
  // The list shows it (off).
  if (a.state === 'open' && running === !!a.off) { if (running) delete a.off; else a.off = 'end'; ctx.changed() }
  const t = a.task ? taskOf(a.task) : undefined
  return { running, ...(t ? { task: { id: t.id, started: t.started, ended: t.ended, code: t.code, stopped: !!t.stopped, ...(t.ended ? { tail: tailLines(t.id, 12).replace(HEAD, '') } : {}) } } : {}) }
}

// After a start: find the program on the port, also when no page looks.
async function adopt(m: SessionMeta, a: LocalApp, task: string) {
  // A few tries: this machine may not say the program.
  for (let tries = 5; tries && a.adopt && a.task === task && a.state === 'open' && taskRuns(a);) {
    if (await listens(a.port)) { tries--; seen.delete(a.port); await checkProgram(m, a) }
    await new Promise((ok) => setTimeout(ok, 500))
  }
}

export async function startApp(m: SessionMeta, a: LocalApp): Promise<AppStatus> {
  if (!a.start) throw new Error('This app has no start command. Ask the session to open it again with one.')
  // After a stop, the task ends a moment after its program.
  for (let i = 0; i < 40 && taskRuns(a) && taskOf(a.task!)!.stopped; i++) await new Promise((ok) => setTimeout(ok, 200))
  // The task is asked last, with nothing to wait for after it: two clicks at once start it once.
  if (await listens(a.port) || a.state !== 'open' || taskRuns(a)) return appStatus(m, a)
  if (!isDir(a.start.cwd)) throw new Error(`There is no folder ${a.start.cwd}`)
  const t = startTask(m.id, { title: `App · ${a.name}`.slice(0, 80), command: a.start.command, cwd: a.start.cwd, notify: 'next', app: a.id })
  a.task = t.id
  a.adopt = true
  seen.delete(a.port)
  ctx.changed()
  void adopt(m, a, t.id)
  return appStatus(m, a)
}

// Stop the app's program: the task that runs it, or else the program that listens on the port, only when it
// is exactly the one that this app may use. The app stays open.
export async function stopApp(m: SessionMeta, a: LocalApp): Promise<AppStatus> {
  if (ctx.ownPorts().includes(a.port)) throw new Error('Codinger itself runs on that port')
  const gone = async () => { for (let i = 0; i < 35; i++) { if (!await listens(a.port)) return true; await new Promise((ok) => setTimeout(ok, 200)) } return false }
  // The user asked for no agent turn at a stop: a task that would start one tells its session later.
  const end = (id: string) => { const t = taskOf(id)!; t.notify = 'next'; stopTask(id, 'user') }
  let off = !await listens(a.port)
  if (taskRuns(a)) { end(a.task!); off = await gone() }
  if (!off) {
    const { pid, program } = await holderOf(a.port)
    if (!pid || !program || pid === process.pid || (program !== a.program && program !== a.startedAs)) throw new Error(`Codinger cannot tell that the program on port ${a.port} is this app, so it did not stop it.`)
    // The session can run it in a task: then all of that task stops.
    const group = process.platform === 'win32' ? 0 : Number(await run('ps', ['-p', String(pid), '-o', 'pgid=']))
    const t = group ? allTasks().find((x) => !x.ended && x.pid === group) : undefined
    if (t) end(t.id); else try { process.kill(pid, 'SIGTERM') } catch { /* gone */ }
    off = await gone()
  }
  if (!off) throw new Error(`${a.name} still runs on port ${a.port}: its program did not stop, or something started it again.`)
  seen.delete(a.port)
  if (a.state === 'open') { a.off = 'stop'; ctx.changed() }
  return appStatus(m, a)
}
export async function restartApp(m: SessionMeta, a: LocalApp): Promise<AppStatus> {
  if (!a.start) throw new Error('This app has no start command. Ask the session to open it again with one.')
  await stopApp(m, a)
  return startApp(m, a)
}
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

// ---- a request to an app -----------------------------------------------------------------------

// Codinger's own answer in place of the app's.
export function appFail(res: http.ServerResponse, status: number, message: string) {
  const e = appError(message)
  res.writeHead(status, { ...e.headers, 'content-security-policy': framedBy(undefined, ctx.frames()) }).end(e.body)
}
export class AppError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status } }

// Only these pages may hold the answer in a frame. The app's other rules stay.
export function framedBy(csp: string | undefined, origins: string[]): string {
  const rule = `frame-ancestors ${origins.join(' ')}`
  const all = (csp ?? '').split(',').map((p) => p.trim()).filter(Boolean).map((p) => p.split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors(\s|$)/i.test(d)).join('; ')).filter(Boolean)
  return [...all, rule].join(', ')
}

// "localhost" is 127.0.0.1 and ::1: try both.
const BOTH = { autoSelectFamily: true } as http.RequestOptions
const PASS = [...REQ_HEADERS, 'accept-language', 'x-requested-with']
export async function appRequest(id: string, path: string, req: http.IncomingMessage, res: http.ServerResponse, readOnly = false) {
  const x = appOf(id)
  if (!x || x.app.state !== 'open') throw new AppError(404, 'This app is not open. Ask the session to open it again.')
  const { app, meta } = x, method = req.method ?? 'GET'
  if ((!app.write || readOnly) && method !== 'GET' && method !== 'HEAD') throw new AppError(405, 'This app is open for reads only')
  if (ctx.ownPorts().includes(app.port)) throw new AppError(403, 'Not this port')
  if (!await checkProgram(meta, app)) throw new AppError(404, 'This app closed, because another program uses its port now.')
  const headers: Record<string, string> = { host: `localhost:${app.port}` }
  for (const h of PASS) if (req.headers[h]) headers[h] = String(req.headers[h])
  if (method !== 'GET' && method !== 'HEAD') headers.origin = `http://localhost:${app.port}`
  // "localhost": some apps listen on 127.0.0.1, some on ::1 only.
  const r = http.request({ host: 'localhost', port: app.port, method, path: path.startsWith('/') ? path : `/${path}`, headers, ...BOTH }, (a) => {
    const out: Record<string, string> = {}
    for (const h of RES_HEADERS) if (a.headers[h] && h !== 'x-codinger-error') out[h] = String(a.headers[h])
    if (a.headers['content-length']) out['content-length'] = String(a.headers['content-length'])
    const to = a.headers.location
    if (to) out.location = to.replace(new RegExp(`^http://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${app.port}(?=/|$)`), '') || '/'
    out['content-security-policy'] = framedBy(out['content-security-policy'], ctx.frames())
    res.writeHead(a.statusCode ?? 502, out)
    a.pipe(res)
    a.on('error', () => res.destroy())
  })
  r.on('error', () => { if (res.headersSent) res.destroy(); else appFail(res, 502, `${app.name} does not answer on port ${app.port}. Is it running?`) })
  res.on('close', () => r.destroy())
  req.pipe(r)
}

// ---- a port here for an app, for this machine's own page ---------------------------------------
//
// This page shows an app in a frame too, and an app of another machine has no address here. So each app
// gets a port of its own on 127.0.0.1, which keeps it apart from the others and from Codinger.

const doors = new Map<string, Promise<number>>()
export type Fetcher = (path: string, init: { method: string; headers: Record<string, string>; body: Uint8Array | null; signal: AbortSignal }) => Promise<Response>
// far: gets it from another machine; none: an app of this one.
export function doorTo(key: string, id: string, far?: Fetcher): Promise<number> {
  const have = doors.get(key)
  if (have) return have
  const p = new Promise<number>((ok, no) => {
    let port = 0
    const s = http.createServer(async (req, res) => {
      // This machine's names only, and only Codinger's page or the app itself.
      const host = req.headers.host ?? '', site = req.headers['sec-fetch-site'], own = `http://${host}`
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return void res.writeHead(403).end()
      if ((site && site !== 'same-origin' && site !== 'none' && req.headers['sec-fetch-mode'] !== 'navigate') || (req.headers.origin && req.headers.origin !== own)) return void res.writeHead(403).end()
      try {
        if (!far) return await appRequest(id, req.url ?? '/', req, res)
        const body: Buffer[] = [], gone = new AbortController()
        res.on('close', () => gone.abort())
        for await (const c of req) body.push(c as Buffer)
        const r = await far(req.url ?? '/', { method: req.method ?? 'GET', headers: Object.fromEntries(PASS.flatMap((h) => req.headers[h] ? [[h, String(req.headers[h])]] : [])), body: body.length ? new Uint8Array(Buffer.concat(body)) : null, signal: gone.signal })
        const out: Record<string, string> = {}
        for (const h of [...RES_HEADERS, 'location']) { const v = r.headers.get(h); if (v) out[h] = v }
        out['content-security-policy'] = framedBy(out['content-security-policy'], ctx.frames())
        res.writeHead(r.status, out)
        if (r.body) Readable.fromWeb(r.body as import('node:stream/web').ReadableStream).on('error', () => res.destroy()).pipe(res)
        else res.end()
      } catch (e) { if (!res.headersSent) appFail(res, e instanceof AppError ? e.status : 502, far ? `no answer from ${key.split('~')[0]}: ${(e as Error).message}` : (e as Error).message) }
    })
    s.on('error', no)
    s.listen(0, '127.0.0.1', () => { port = (s.address() as { port: number }).port; ok(port) })
    s.unref()
  })
  doors.set(key, p)
  p.catch(() => doors.delete(key))
  return p
}

// ---- asking, and your answer -----------------------------------------------------------------

function close(m: SessionMeta, a: LocalApp, why?: string) {
  a.state = 'closed'
  if (why) a.why = why
  ctx.changed()
}
// Archive an app, or take it out of the archive. An archived app is closed, so nothing reaches its port
// from outside; its program runs on, if it runs. Out of the archive, it stays closed until you open it.
export function archiveApp(m: SessionMeta, id: string, on: boolean) {
  const a = m.apps?.find((x) => x.id === id)
  if (!a || (a.state !== 'open' && a.state !== 'closed')) throw new Error('No such app')
  if (on) { a.archived = Date.now(); a.state = 'closed' } else delete a.archived
  ctx.changed()
}
// Star an app, or take its star away.
export function starApp(m: SessionMeta, id: string, on: boolean) {
  const a = m.apps?.find((x) => x.id === id)
  if (!a || (a.state !== 'open' && a.state !== 'closed')) throw new Error('No such app')
  if (on) a.starred ??= Date.now()
  else delete a.starred
  ctx.changed()
}
// The session was archived: what it still asks for goes. Its open apps stay.
export function dropAsks(m: SessionMeta) {
  for (const a of m.apps ?? []) if (a.state === 'asked') a.state = 'no'
}

// Codinger on that port, this one or another: a request there would count as one from this machine.
async function isCodinger(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://localhost:${port}/_remote/whoami`, { signal: AbortSignal.timeout(3000) })
    const j = await r.json() as { web?: unknown }
    return typeof j.web === 'boolean'
  } catch { return false }
}
const answers = (port: number) => new Promise<boolean>((ok) => {
  const r = http.request({ host: 'localhost', port, path: '/', method: 'HEAD', timeout: 5000, ...BOTH }, (x) => { x.resume(); ok(true) })
  r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false) })
  r.end()
})

function startOf(x: unknown, dir: string): AppStart {
  const o = x as { command?: unknown; cwd?: unknown }
  const command = typeof o?.command === 'string' ? o.command.trim() : ''
  if (!command) throw new Error('Give the command of start, for example { "command": "npm start" }')
  if (command.length > 2000) throw new Error('The start command is too long for the user to read: put it in a script')
  const cwd = path.resolve(dir, expandHome(String(o.cwd ?? '') || dir))
  if (!isDir(cwd)) throw new Error(`There is no folder ${cwd}`)
  return { command, cwd }
}

export const appTool = (sid: string): Tool => ({
  name: 'open_app',
  description: 'Let the user open a web app that runs on this machine, at http://localhost:<port>/, from any of the user\'s browsers and machines, also from a phone. The user sees a block with your reason and Open and Do not open; after Open, the app shows in the preview pane. Nothing else on this machine becomes reachable. The app gets a web address of its own, so absolute paths such as /api/x work, and it gets Host: localhost:<port>. Not supported: WebSockets (no live reload), cookies, a service worker of the app, and links with the full address http://localhost:<port>/. Start the app first (start_task). Always give start, the command that starts the app: the user sees it in the block, and can then stop, start and restart the app from its entry in the list, with no turn of yours. The folder and the command of start say which app it is: the list has one entry for them, so give the same ones each time. To change the start command of an app, call open_app again with replaces. With close: end the access to an app that you opened. To show a page only on this machine, show_artifact with url is enough.',
  inputSchema: {
    type: 'object',
    properties: {
      port: { type: 'number', description: 'The local port that the app listens on' },
      name: { type: 'string', description: 'What the app is, in 1 to 5 words' },
      reason: { type: 'string', description: 'What the user can do there, in one or two short sentences. Say what data it shows.' },
      write: { type: 'boolean', description: 'true: requests other than GET and HEAD go through, so that the app can change data. Omit it for an app that only shows data.' },
      encrypted_only: { type: 'boolean', description: 'true for sensitive data: through the hub, only browsers and machines with end-to-end encryption can open it.' },
      start: {
        type: 'object', required: ['command'],
        description: 'Required to open an app: how to start it when it does not run. The command must keep running while the app runs, and must need no input. It runs as a task of your session.',
        properties: {
          command: { type: 'string', description: 'The shell command, for example "npm start". Put the environment variables that it needs in it. No secrets: the user reads it, and it is saved.' },
          cwd: { type: 'string', description: "The directory to run it in; your session's by default" },
        },
      },
      replaces: { type: 'string', description: 'The id of an app of your session that this one takes the place of, when its start command or folder changed' },
      close: { type: 'string', description: 'The id of an app to close, in place of the other fields' },
    },
  },
  run: async ({ port, name, reason, write, encrypted_only, start, replaces, close: shut }) => {
    const m = ctx.meta(sid)!
    if (shut) {
      const a = m.apps?.find((x) => x.id === shut)
      if (!a || (a.state !== 'open' && a.state !== 'asked')) throw new Error(`No open app \`${shut}\` in your session`)
      // One that you never opened is not a closed app: the page would offer to open it again.
      if (a.state === 'asked') { a.state = 'no'; a.why = 'The session took its request back'; ctx.changed() } else close(m, a)
      return `Closed "${a.name}".`
    }
    const n = Number(port), title = String(name ?? '').trim().slice(0, 60), why = String(reason ?? '').trim().slice(0, 1000)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Give the port of the app')
    if (!title || !why) throw new Error('Give a name and a reason: the user reads them')
    if (start == null) throw new Error('Give start, the command that starts the app: the user starts and restarts the app with it')
    const begin = startOf(start, m.cwd)
    const prior = replaces ? m.apps?.find((x) => x.id === replaces) : undefined
    if (replaces && !prior) throw new Error(`No app \`${replaces}\` in your session`)
    if (ctx.ownPorts().includes(n) || await isCodinger(n)) throw new Error('Codinger itself runs on that port: it cannot open that')
    if (!await answers(n)) throw new Error(`Nothing answers at http://localhost:${n}/. Start the app first.`)
    const same = m.apps?.find((x) => x.port === n && (x.state === 'open' || x.state === 'asked') && !!x.write === (write === true) && (x.encryptedOnly || encrypted_only !== true) && x.start?.command === begin.command && x.start.cwd === begin.cwd)
    if (same) return same.state === 'open' ? `It is open already (\`${same.id}\`).` : `You asked for it already (\`${same.id}\`): the user did not answer yet.`
    seen.delete(n)
    const program = await programNow(n)
    const a: LocalApp = { id: Array.from(randomBytes(12), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''), ts: Date.now(), port: n, name: title, reason: why, state: 'asked', ...(program ? { program } : {}), ...(write === true ? { write: true } : {}), ...(encrypted_only === true ? { encryptedOnly: true } : {}), start: begin, ...(prior ? { replaces: prior.id } : {}) }
    // It takes the place of the older runs of the same app: a request that waits ends now, an open one at
    // your Open. "Encrypted only" stays, so a new request cannot take it off unseen.
    const before = ctx.metas().flatMap((o) => (o.apps ?? []).filter((x) => x.state !== 'no' && (x === prior || sameApp(x, a, o === m) || (o === m && x.port === n))))
    if (before.some((x) => x.encryptedOnly)) a.encryptedOnly = true
    for (const x of m.apps ?? []) if (x.state === 'asked' && before.includes(x)) { x.state = 'no'; x.why = 'A newer request took its place' }
    const old = (m.apps ?? []).filter((x) => x.state === 'open' || x.state === 'asked'), keep = (m.apps ?? []).filter((x) => canReopen(m.apps, x)), done = (m.apps ?? []).filter((x) => !old.includes(x) && !keep.includes(x)).slice(-20)
    m.apps = [...done, ...keep, ...old, a]
    ctx.changed()
    void ctx.push({ title: m.title, body: `Asks to open the app "${title}" on port ${n}`, session: sid })
    return `Held for the user's OK as \`${a.id}\`: the user sees a block in your session with Open and Do not open. You get a message with the answer. Do not ask again.`
  },
})

// Your Open on a closed app. An app with a start command starts too, when it does not run.
// The session gets no note: a note would start a turn of its agent.
export async function reopenApp(m: SessionMeta, a: LocalApp): Promise<AppStatus> {
  if (!canReopen(m.apps, a)) throw new Error('This app cannot open again. Ask the session to open it.')
  if (ctx.ownPorts().includes(a.port) || await isCodinger(a.port)) throw new Error('Codinger itself runs on that port: it cannot open that')
  const runs = await listens(a.port)
  seen.delete(a.port)
  if (runs && !programFits(a, await programNow(a.port), taskRuns(a))) throw new Error(`Another program uses port ${a.port} now. Stop it first, or ask the session to open the app again.`)
  // It can have changed during the waits: two clicks at once open it once.
  if (!canReopen(m.apps, a)) return appStatus(m, a)
  a.state = 'open'
  delete a.why
  delete a.archived
  ctx.changed()
  return !runs && a.start ? startApp(m, a) : appStatus(m, a)
}
export function answerApp(m: SessionMeta, id: string, yes: boolean, o: { encryptedOnly?: boolean; note?: string }) {
  const a = m.apps?.find((x) => x.id === id)
  if (!a || (a.state !== 'asked' && a.state !== 'open')) throw new Error('No such app, or it is closed')
  if (a.state === 'open') {
    if (yes) throw new Error('It is open already')
    // The session gets no note: a note would start a turn of its agent.
    return close(m, a)
  }
  a.state = yes ? 'open' : 'no'
  // The older runs of the same app close: the list has one entry for it.
  // Another app of the session on this port closes too, but it keeps its entry.
  if (yes) for (const o of ctx.metas()) for (const x of o.apps ?? []) {
    if (x === a) continue
    if (o === m && x.id === a.replaces) x.replaced = true
    // The star moves to the new entry.
    if (x.starred && (x.replaced && x.id === a.replaces || sameApp(x, a, o === m))) { a.starred = x.starred; delete x.starred }
    if (x.state !== 'open') continue
    if (x.replaced || sameApp(x, a, o === m)) { x.state = 'closed'; x.why = 'A newer request took its place' }
    else if (o === m && x.port === a.port) { x.state = 'closed'; x.why = 'Another app uses its port now' }
  }
  if (yes && o.encryptedOnly !== undefined) a.encryptedOnly = o.encryptedOnly || undefined
  ctx.changed()
  if (yes) ctx.show(m.id, a.id)
  const words = o.note?.trim() ? `\n\nThe user's note: ${o.note.trim()}` : ''
  if (!m.archived) ctx.note(m.id, (yes ? `The user opened your app "${a.name}" (port ${a.port}, \`${a.id}\`).${a.encryptedOnly ? ' Through the hub, only browsers and machines with end-to-end encryption can open it.' : ''} ${a.start ? 'The user can stop it, and start it again with your start command.' : 'Keep it running.'} It stays open when the session is archived. It closes when the user closes it, or when another program uses the port.` : `The user said no to opening your app "${a.name}" on port ${a.port}. Do not ask again unless the user asks.`) + words)
}
