// Local apps (shared/apps.ts): a session asks with open_app to open one port of this machine to you,
// and you say yes on a block in the session. Then your browsers and your other machines get that port,
// through the hub or this machine's own page, each app at a web address of its own.
//
// What keeps the rest of the machine closed:
// - Only an app that you opened answers, and only on its port. Codinger's own ports never do.
// - The program on the port must be the one that you saw when you said yes; else the app closes.
// - GET and HEAD only, unless the block said that it can change data.
// - A caller who cannot see the session cannot see its app.
// - The answer may show only in a frame of Codinger's page (frame-ancestors).
//
// The app sees a request from this machine: Host is localhost:<port>.

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { Readable } from 'node:stream'
import { APP_ID, appError, type LocalApp } from '../shared/apps.ts'
import { REQ_HEADERS, RES_HEADERS } from '../shared/remote.ts'
import type { SessionMeta } from '../shared/types.ts'
import type { Tool } from './mcp.ts'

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
export const openApps = () => ctx.metas().filter((m) => !m.archived).flatMap((m) => (m.apps ?? []).filter((a) => a.state === 'open').map((a) => a.id)).slice(0, 80)

// ---- the program on a port -------------------------------------------------------------------

const run = (cmd: string, args: string[]) => new Promise<string>((ok) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (_e, out) => ok(String(out ?? ''))))
// Its command line; '' when this machine does not say.
async function programOn(port: number): Promise<string> {
  if (process.platform === 'win32') {
    const ps = `$p=(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if($p){(Get-CimInstance Win32_Process -Filter "ProcessId=$p").CommandLine}`
    return (await run('powershell', ['-NoProfile', '-Command', ps])).trim().slice(0, 300)
  }
  const pid = /^p(\d+)$/m.exec(await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']))?.[1]
  return pid ? (await run('ps', ['-p', pid, '-o', 'command='])).trim().slice(0, 300) : ''
}
const seen = new Map<number, { at: number; program: Promise<string> }>()
const programNow = (port: number) => {
  const c = seen.get(port)
  if (c && Date.now() - c.at < 5000) return c.program
  const program = programOn(port)
  seen.set(port, { at: Date.now(), program })
  return program
}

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
  if (!x || x.app.state !== 'open' || x.meta.archived) throw new AppError(404, 'This app is not open. Ask the session to open it again.')
  const { app, meta } = x, method = req.method ?? 'GET'
  if ((!app.write || readOnly) && method !== 'GET' && method !== 'HEAD') throw new AppError(405, 'This app is open for reads only')
  if (ctx.ownPorts().includes(app.port)) throw new AppError(403, 'Not this port')
  const now = await programNow(app.port)
  if (now && app.program && now !== app.program) {
    close(meta, app, 'Another program uses its port now')
    throw new AppError(404, 'This app closed, because another program uses its port now.')
  }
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
export function closeAll(m: SessionMeta) {
  for (const a of m.apps ?? []) if (a.state === 'open') a.state = 'closed'; else if (a.state === 'asked') a.state = 'no'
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

export const appTool = (sid: string): Tool => ({
  name: 'open_app',
  description: 'Let the user open a web app that runs on this machine, at http://localhost:<port>/, from any of the user\'s browsers and machines, also from a phone. The user sees a block with your reason and Open and Do not open; after Open, the app shows in the preview pane. Nothing else on this machine becomes reachable. The app gets a web address of its own, so absolute paths such as /api/x work, and it gets Host: localhost:<port>. Not supported: WebSockets (no live reload), cookies, a service worker of the app, and links with the full address http://localhost:<port>/. Start the app first (start_task). With close: end the access to an app that you opened. To show a page only on this machine, show_artifact with url is enough.',
  inputSchema: {
    type: 'object',
    properties: {
      port: { type: 'number', description: 'The local port that the app listens on' },
      name: { type: 'string', description: 'What the app is, in 1 to 5 words' },
      reason: { type: 'string', description: 'What the user can do there, in one or two short sentences. Say what data it shows.' },
      write: { type: 'boolean', description: 'true: requests other than GET and HEAD go through, so that the app can change data. Omit it for an app that only shows data.' },
      encrypted_only: { type: 'boolean', description: 'true for sensitive data: through the hub, only browsers and machines with end-to-end encryption can open it.' },
      close: { type: 'string', description: 'The id of an app to close, in place of the other fields' },
    },
  },
  run: async ({ port, name, reason, write, encrypted_only, close: shut }) => {
    const m = ctx.meta(sid)!
    if (shut) {
      const a = m.apps?.find((x) => x.id === shut)
      if (!a || (a.state !== 'open' && a.state !== 'asked')) throw new Error(`No open app \`${shut}\` in your session`)
      close(m, a)
      return `Closed "${a.name}".`
    }
    const n = Number(port), title = String(name ?? '').trim().slice(0, 60), why = String(reason ?? '').trim().slice(0, 1000)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Give the port of the app')
    if (!title || !why) throw new Error('Give a name and a reason: the user reads them')
    if (ctx.ownPorts().includes(n) || await isCodinger(n)) throw new Error('Codinger itself runs on that port: it cannot open that')
    if (!await answers(n)) throw new Error(`Nothing answers at http://localhost:${n}/. Start the app first.`)
    const same = m.apps?.find((x) => x.port === n && (x.state === 'open' || x.state === 'asked') && !!x.write === (write === true) && (x.encryptedOnly || encrypted_only !== true))
    if (same) return same.state === 'open' ? `It is open already (\`${same.id}\`).` : `You asked for it already (\`${same.id}\`): the user did not answer yet.`
    seen.delete(n)
    const program = await programNow(n)
    const a: LocalApp = { id: Array.from(randomBytes(12), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''), ts: Date.now(), port: n, name: title, reason: why, state: 'asked', ...(program ? { program } : {}), ...(write === true ? { write: true } : {}), ...(encrypted_only === true ? { encryptedOnly: true } : {}) }
    const old = (m.apps ?? []).filter((x) => x.state === 'open' || x.state === 'asked'), done = (m.apps ?? []).filter((x) => !old.includes(x)).slice(-20)
    m.apps = [...done, ...old, a]
    ctx.changed()
    void ctx.push({ title: m.title, body: `Asks to open the app "${title}" on port ${n}`, session: sid })
    return `Held for the user's OK as \`${a.id}\`: the user sees a block in your session with Open and Do not open. You get a message with the answer. Do not ask again.`
  },
})

export function answerApp(m: SessionMeta, id: string, yes: boolean, o: { encryptedOnly?: boolean; note?: string }) {
  const a = m.apps?.find((x) => x.id === id)
  if (!a || (a.state !== 'asked' && a.state !== 'open')) throw new Error('No such app, or it is closed')
  if (a.state === 'open') {
    if (yes) throw new Error('It is open already')
    close(m, a)
    if (!m.archived) ctx.note(m.id, `The user closed your app "${a.name}" (port ${a.port}).`)
    return
  }
  a.state = yes ? 'open' : 'no'
  if (yes && o.encryptedOnly !== undefined) a.encryptedOnly = o.encryptedOnly || undefined
  ctx.changed()
  if (yes) ctx.show(m.id, a.id)
  const words = o.note?.trim() ? `\n\nThe user's note: ${o.note.trim()}` : ''
  if (!m.archived) ctx.note(m.id, (yes ? `The user opened your app "${a.name}" (port ${a.port}, \`${a.id}\`).${a.encryptedOnly ? ' Through the hub, only browsers and machines with end-to-end encryption can open it.' : ''} Keep it running. It closes when the session is archived, or when another program uses the port.` : `The user said no to opening your app "${a.name}" on port ${a.port}. Do not ask again unless the user asks.`) + words)
}
