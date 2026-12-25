// Remote access, this machine's end. Two jobs, both through the hub at
// web.codinger.app (remote/, a Cloudflare Worker):
//
// - Serving: one outbound WebSocket to the hub, which sends through it
//   everything for web.codinger.app/m/<name>/. Each request is replayed on this
//   server at 127.0.0.1, and each browser WebSocket gets its own local one, so
//   the server sees what it sees from a local page. Nothing listens for
//   connections from outside. artifacts.codinger.app/m/<name>/… goes the same
//   way to the artifacts server (server/artifacts.ts).
// - Reaching your other machines: /api/remote/m/<other>/… on this server goes to
//   the hub's /m/<other>/… with this machine's token, so the local page needs no
//   sign-in of its own.
//
// "Connect this machine" asks the hub for a code; you approve it on
// web.codinger.app, signed in, and the machine gets its token. Remote access can be
// turned off and on again; Disconnect forgets the token.
//
// End-to-end encryption (server/e2e.ts, docs/hub-encryption-design.md): a paired browser or machine
// opens one WebSocket to TUNNEL_PATH, and its requests and WebSockets come out of it here. When this
// machine requires encryption, refuse() below stops all else.
//
// A channel's messages to the hub go in batches: the first at once, the rest
// within BATCH_MS of it in one frame (the hub pays for each frame it gets).

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable, type Duplex } from 'node:stream'
import WebSocket, { WebSocketServer } from 'ws'
import { FROM_HEADER, machineName, PART_BYTES, PARTS_AHEAD, PING, PONG, REQ_HEADERS, RES_HEADERS, type Caller, type HubMsg, type MachineMsg, type RemoteMachine } from '../shared/remote.ts'
import { cleanSharing, DEFAULT_SHARING, type Sharing } from '../shared/sharing.ts'
import { DEFAULT_HUB, hubName } from '../shared/hub.ts'
import type { RemoteStatus } from '../shared/types.ts'
import { APP_PATH, appError } from '../shared/apps.ts'
import { DATA } from './store.ts'
import { iconOf } from './icons.ts'
import { dropSubs, e2eIncoming, e2eLevel, e2ePeer, gzip, keepSub, packs, pushSubs, startE2e } from './e2e.ts'
import { encrypt, endpointId, type PushNote } from '../shared/webpush.ts'
import { fetchAgain, TUNNEL_PATH, TunnelError, type Handlers, type Pipe, type Req, type Res, type Sock } from '../shared/tunnel.ts'
import { accessFor } from '../shared/sharing.ts'
import { readSafe, writeSafe } from './safefile.ts'

const BATCH_MS = Number(process.env.CODINGER_REMOTE_BATCH_MS) || 1000
// A ping to the hub this often; no answer by the next one ends the socket, and it connects again.
const PING_MS = 30_000
// The hub's address: chosen in Settings (saved), else CODINGER_REMOTE_HUB, else the maintainer's
// hub (shared/hub.ts). Anyone can run a hub of their own: remote/README.md.
const ENV_HUB = (process.env.CODINGER_REMOTE_HUB ?? DEFAULT_HUB).replace(/\/$/, '')
const FILE = path.join(DATA, 'remote.json')

// sharing: what each caller can see and do here (shared/sharing.ts); none kept: everything, with everyone.
type Saved = { on: boolean; name: string; token?: string; hub?: string; label?: string; sharing?: Sharing }
let saved: Saved = { on: false, name: machineName(os.hostname().replace(/\.local$/, '')) }
saved = { ...saved, ...readSafe<Partial<Saved>>(FILE) }  // nothing when not set up
const hubUrl = () => saved.hub ?? ENV_HUB
// Forget the token; keep the name and the hub's address.
const unlink = () => { saved = { on: false, name: saved.name, ...(saved.hub ? { hub: saved.hub } : {}), ...(saved.sharing ? { sharing: saved.sharing } : {}) } }
const save = () => writeSafe(FILE, JSON.stringify(saved, null, 1), { mode: 0o600, keep: true })

let port = 0
let artPort = 0
let changed: (s: RemoteStatus) => void = () => {}
let hub: WebSocket | null = null
let connected = false
let linking: { code: string; url: string } | null = null
let retry: NodeJS.Timeout | null = null

// This machine's name on the hub: its page comes through at <hub>/m/<name>/.
export const remoteName = () => saved.name
export function remoteStatus(): RemoteStatus {
  return { hub: hubUrl(), name: saved.name, ...(saved.label ? { label: saved.label } : {}), on: saved.on, linked: !!saved.token, connected, ...(linking ? { linking } : {}) }
}
const tell = () => changed(remoteStatus())

// ---- sharing (shared/sharing.ts) ---------------------------------------------------

export const sharing = (): Sharing => saved.sharing ?? DEFAULT_SHARING
let sharingChanged: () => void = () => {}
export const onSharingChange = (f: () => void) => { sharingChanged = f }
export function setSharing(x: unknown): Sharing {
  saved.sharing = cleanSharing(x)
  save()
  sharingChanged()
  return saved.sharing
}

// The caller of a request that came through the hub, from the header that this file sets (below);
// null for a request from a hub that does not say.
export function callerOf(headers: http.IncomingHttpHeaders): Caller | null {
  const v = headers[FROM_HEADER]
  if (typeof v !== 'string') return null
  try {
    const c = JSON.parse(v) as Caller
    return c.kind === 'machine' && typeof c.id === 'string' ? c : c.kind === 'web' ? c : null
  } catch { return null }
}

// Headers for the local request: the ones the hub passed, never one of Codinger's own (a caller
// must not be able to say who it is), and who the hub says the caller is.
// encrypted: it came through an encrypted connection, so the caller is who its key says (TUNNEL_HEADER).
function localHeaders(h: Record<string, string>, from?: Caller, encrypted = false): Record<string, string> {
  const out = Object.fromEntries(Object.entries(h).filter(([k]) => !k.toLowerCase().startsWith('x-codinger-')))
  return { ...out, ...(from ? { [FROM_HEADER]: JSON.stringify(from) } : {}), ...(encrypted ? { [TUNNEL_HEADER]: '1' } : {}) }
}
export const TUNNEL_HEADER = 'x-codinger-tunnel'
// The request is for a local app at the app's own address, or from another machine's server: never from a
// page of Codinger's own origin, where an app's script must not run.
export const APP_HEADER = 'x-codinger-app'

// The hub and this machine's token, to publish there (server/share.ts); null before it is connected.
export const hubAuth = () => saved.token ? { hub: hubUrl(), token: saved.token } : null

export function startRemote(localPort: number, artifactsPort: number, onChange: (s: RemoteStatus) => void, onE2e: () => void) {
  port = localPort
  artPort = artifactsPort
  changed = onChange
  void startE2e({
    name: () => saved.name,
    id: async () => (await hubMachines()).find((m) => m.name === saved.name)?.id,
    online: async () => (await hubMachines()).filter((m) => m.connected && m.name !== saved.name).map((m) => m.name),
    changed: onE2e,
    dial, handlers: tunnelHandlers,
    dropPlain: () => { for (const c of plainChans.values()) c.end() },
    full: (d) => !!d.id && !!accessFor(sharing(), d.id)?.all || sharing().mode === 'all',
  })
  if (saved.on && saved.token) connect()
}

// ---- the settings -------------------------------------------------------------

export async function remoteLink(name: string, hub?: string): Promise<RemoteStatus> {
  saved.name = machineName(name || saved.name)
  if (hub?.trim()) setHub(hub)
  save()
  // Say why it failed: a network or certificate problem shows only in the cause.
  const r = await fetch(`${hubUrl()}/_remote/link/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: saved.name }) })
    .catch((e: Error & { cause?: Error }) => { throw new Error(`Could not reach ${hubUrl()}: ${e.cause?.message ?? e.message}`) })
  if (!r.ok) throw new Error(`${hubUrl()} answered ${r.status}: ${(await r.text()).slice(0, 200)}`)
  const { code, poll, url } = await r.json() as { code: string; poll: string; url: string }
  linking = { code, url }
  tell()
  // Wait for your approval on the web, for as long as the code lasts.
  const until = Date.now() + 10 * 60_000
  const wait = async () => {
    if (linking?.code !== code) return
    if (Date.now() > until) { linking = null; tell(); return }
    try {
      const p = await fetch(`${hubUrl()}/_remote/link/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, poll }) })
      const j = await p.json() as { token?: string; name?: string; waiting?: boolean }
      if (j.token) {
        Object.assign(saved, { token: j.token, name: j.name ?? saved.name, on: true })
        save()
        linking = null
        connect()
        tell()
        return
      }
      if (!p.ok) { linking = null; tell(); return }
    } catch { /* try again */ }
    setTimeout(wait, 2000).unref()
  }
  setTimeout(wait, 2000).unref()
  return remoteStatus()
}

// An address the hub answers at: "web.codinger.app" or a full URL. Empty: the default.
function setHub(hub: string) {
  const h = hub.trim().replace(/\/$/, '')
  if (!h) delete saved.hub
  else saved.hub = /^https?:\/\//.test(h) ? h : `https://${h}`
}

// Another address of the same hub: the token works there too, so no new approval.
export function remoteHub(hub: string) {
  setHub(hub)
  save()
  if (saved.on && saved.token) { disconnect(); connect() }
  tell()
}

export function remoteCancelLink() { linking = null; tell() }

export function remoteOn(on: boolean) {
  saved.on = on && !!saved.token
  save()
  if (saved.on) connect()
  else disconnect()
  tell()
}

// Forget this machine's token (approve it again to come back).
export function remoteForget() {
  disconnect()
  unlink()
  save()
  tell()
}

// ---- serving: the socket to the hub ------------------------------------------------

function connect() {
  if (hub || !saved.token) return
  if (retry) { clearTimeout(retry); retry = null }
  const local = `127.0.0.1:${port}`
  const ws = new WebSocket(`${hubUrl().replace(/^http/, 'ws')}/_remote/connect`, { headers: { authorization: `Bearer ${saved.token}` }, handshakeTimeout: PING_MS })
  hub = ws
  const chans = new Map<string, { in(data: string): void; end(): void }>()
  // Answers going in parts; null until the hub says it takes them.
  let outs: Map<string, Out> | null = null
  sendHub = (m) => { if (hub === ws) send(m) }
  const send = (m: MachineMsg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)) }
  // A socket can die with no close on either end (a dropped route): both still say connected,
  // and requests for this machine wait at the hub until they time out. The hub's runtime answers
  // PING only on a socket the hub still holds; a WebSocket ping got answers where it held none.
  let alive = true
  let beat: NodeJS.Timeout | null = null

  ws.on('open', () => {
    wait = 1000; connected = true; tell()
    beat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.send(PING) }, PING_MS)
    beat.unref()
  })
  ws.on('unexpected-response', (_req, res) => {
    // The hub does not know this token any more: forgotten on the web.
    if (res.statusCode === 403) { unlink(); save() }
  })
  ws.on('message', (raw) => {
    if (String(raw) === PONG) { alive = true; return }
    let m: HubMsg
    try { m = JSON.parse(String(raw)) } catch { return }
    // The hub says who this machine is there (a rename or a new display name, from anywhere).
    if (m.t === 'hello') { send({ t: 'apps', ids: apps() }); outs = m.parts ? outs ?? new Map() : null; saved.name = m.name; if (m.label) saved.label = m.label; else delete saved.label; save(); tell(); return }
    if (m.t === 'bye') {
      if (m.why === 'forgotten') { unlink(); save(); disconnect(); tell() }
      else { disconnect(); wait = 1000; connect() }
      return
    }
    if (m.t === 'req') { if (!refuse(m, send)) request(local, m, send, outs) }
    else if (m.t === 'ack') outs?.get(m.id)?.ack()
    else if (m.t === 'cancel') outs?.get(m.id)?.cancel()
    else if (m.t === 'open' && m.path === TUNNEL_PATH) chans.set(m.chan, new TunnelChan(m, send, () => chans.delete(m.chan)))
    else if (m.t === 'open') {
      if (e2eLevel() === 'required') { send({ t: 'msgs', chan: m.chan, data: [JSON.stringify({ type: 'e2eRequired', name: saved.name })] }); send({ t: 'close', chan: m.chan }); return }
      const c = new Chan(local, m, send, () => { chans.delete(m.chan); plainChans.delete(m.chan) })
      chans.set(m.chan, c); plainChans.set(m.chan, c)
    }
    else if (m.t === 'msg') chans.get(m.chan)?.in(m.data)
    else if (m.t === 'close') { chans.get(m.chan)?.end(); chans.delete(m.chan) }
  })
  ws.on('close', (code) => {
    if (beat) clearInterval(beat)
    for (const c of chans.values()) c.end()
    chans.clear()
    for (const o of outs?.values() ?? []) o.cancel()
    // A socket let go of on purpose (off, renamed, replaced) changes nothing more.
    if (hub !== ws) return
    hub = null
    connected = false
    if (code === 4001) { unlink(); save() } // disconnected on the web
    tell()
    if (!saved.on || !saved.token || code === 1012) return
    if (code === 4002) wait = 200 // renamed: back at once, under the new name
    retry = setTimeout(connect, wait)
    retry.unref()
    wait = Math.min(wait * 2, 60_000)
  })
  ws.on('error', () => { /* the close handler tries again */ })
}
let wait = 1000

// The local apps that are open (server/apps.ts), for the hub: again when they change.
let sendHub: (m: MachineMsg) => void = () => {}
let apps: () => string[] = () => [], told = ''
export const onApps = (f: () => string[]) => { apps = f }
export function appsChanged() { const ids = apps(), s = ids.join(); if (s !== told) { told = s; sendHub({ t: 'apps', ids }) } }
// A request to another machine, for this machine's own page: encrypted when it can be.
export async function farFetch(target: string, init: { method: string; headers: Record<string, string>; body: Uint8Array | null; signal?: AbortSignal }): Promise<Response> {
  const [, name, rest] = /^\/m\/([^/?]+)(\/.*)$/.exec(target)!
  const r = await fetchAgain(() => e2ePeer(name), rest, init)
  return r ?? await fetch(hubUrl() + target, { method: init.method, headers: { ...init.headers, authorization: `Bearer ${saved.token}` }, body: init.body as Uint8Array<ArrayBuffer> | null, redirect: 'manual', signal: init.signal })
}

function disconnect() {
  if (retry) { clearTimeout(retry); retry = null }
  const ws = hub
  hub = null
  connected = false
  ws?.close(1000, 'Turned off')
}

// The plain WebSockets that browsers and machines hold here now.
const plainChans = new Map<string, Chan>()

// When this machine requires encryption: only the page's own files go in plain form, by name.
const PAGE_FILE = /^\/(assets\/[\w.-]+|[\w-]+\.(png|js|html|webmanifest))?(\?.*)?$/
function refuse(m: Extract<HubMsg, { t: 'req' }>, send: (m: MachineMsg) => void): boolean {
  if (e2eLevel() !== 'required') return false
  if (!m.art && (m.method === 'GET' || m.method === 'HEAD') && PAGE_FILE.test(m.path)) return false
  const body = { error: `${saved.name} takes only encrypted connections. Pair this browser or machine with it in Settings → Remote access.`, e2e: 'required' }
  send({ t: 'res', id: m.id, status: 403, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)).toString('base64') })
  return true
}

// The hub's end of an encrypted connection. Frames that come together go in one message.
class TunnelChan {
  private pipe: Pipe
  private out: string[] = []
  private size = 0
  private timer: NodeJS.Timeout | null = null
  private first = true
  private done = false
  private flush: () => void

  private from: Caller | undefined
  constructor(m: Extract<HubMsg, { t: 'open' }>, send: (m: MachineMsg) => void, gone: () => void) {
    this.from = m.from
    this.flush = () => {
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
      if (this.out.length) send({ t: 'msgs', chan: m.chan, data: this.out })
      this.out = []; this.size = 0
    }
    this.pipe = {
      send: (s) => {
        if (this.done) return
        this.out.push(s); this.size += s.length
        if (this.size > PART_BYTES) this.flush()
        else this.timer ??= setTimeout(this.flush, 4)
      },
      close: () => { if (this.done) return; this.flush(); this.done = true; send({ t: 'close', chan: m.chan }); gone(); this.pipe.onClose() },
      onText: () => {}, onClose: () => {},
    }
  }
  in(data: string) {
    if (!this.first) return this.pipe.onText(data)
    this.first = false
    void e2eIncoming(this.pipe, data, this.from)
  }
  end() { if (this.done) return; this.done = true; if (this.timer) clearTimeout(this.timer); this.pipe.onClose() }
}

// What comes out of an encrypted connection, replayed here as request() and Chan do.
// key: the paired browser's or machine's public key (KEY_HEADER). only: 'artifacts' (the artifacts server answers), or a local
// app's id (server/apps.ts).
export const KEY_HEADER = 'x-codinger-key'
function tunnelHandlers(from: Caller, only: string | undefined, key: string): Handlers {
  const artifacts = only === 'artifacts', app = artifacts ? undefined : only
  const to = artifacts ? artPort : port, local = `127.0.0.1:${to}`
  const headersOf = (h: Record<string, string>) => {
    const low = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]))
    return { ...localHeaders(Object.fromEntries(REQ_HEADERS.flatMap((k) => low[k] ? [[k, low[k]]] : [])), from, true), host: local, ...(artifacts ? { 'x-codinger-base': `/m/${saved.name}` } : { origin: `http://${local}` }), 'x-codinger-remote': '1', [KEY_HEADER]: key, ...(app || from.kind === 'machine' ? { [APP_HEADER]: '1' } : {}) }
  }
  return {
    http: (q: Req) => new Promise<Res>((ok, no) => {
      if (!q.path.startsWith('/')) throw new Error('Bad address')
      const r = http.request({ host: '127.0.0.1', port: to, method: q.method, path: app ? `${APP_PATH}${app}${q.path}` : q.path, headers: headersOf(q.headers), signal: q.signal }, (res) => {
        const headers: Record<string, string> = {}
        for (const h of only || q.path.startsWith(APP_PATH) ? [...RES_HEADERS, 'location'] : RES_HEADERS) { const v = res.headers[h]; if (v) headers[h] = String(v) }
        const status = res.statusCode ?? 502
        const gz = status === 200 && packs(headers['content-type'] ?? '')
        if (!gz && res.headers['content-length']) headers['content-length'] = String(res.headers['content-length'])
        ok({ status, headers, gz, body: gz ? res.on('error', () => {}).pipe(gzip()) : res })
      })
      r.on('error', (e) => q.signal.aborted ? no(e) : app || q.path.startsWith(APP_PATH) ? ok({ status: 502, headers: appError('').headers, body: Readable.from([Buffer.from(appError(e.message).body)]) }) : ok({ status: 502, headers: { 'content-type': 'application/json' }, body: Readable.from([Buffer.from(JSON.stringify({ error: e.message }))]) }))
      if (q.body) Readable.from(q.body).on('error', () => r.destroy()).pipe(r)
      else r.end()
    }),
    ws: (p: string, s: Sock) => {
      if (only) return s.close()
      const early: string[] = [], ws = new WebSocket(`ws://${local}${p.startsWith('/') ? p : '/'}`, { headers: headersOf({}) })
      const out = batch((list) => { for (const d of list) s.send(d) })
      s.onmessage = (e) => { if (ws.readyState === WebSocket.OPEN) ws.send(e.data); else early.push(e.data) }
      s.onclose = () => { out.stop(); ws.close() }
      ws.on('open', () => { for (const d of early) ws.send(d) })
      ws.on('message', (d) => out.add(String(d)))
      ws.on('close', () => { out.flush(); s.close() })
      ws.on('error', () => { /* close follows */ })
    },
  }
}

// The first message after a quiet spell goes at once; the rest within BATCH_MS go together.
function batch(send: (list: string[]) => void) {
  let list: string[] = [], timer: NodeJS.Timeout | null = null, last = 0
  const flush = () => { if (timer) clearTimeout(timer); timer = null; if (list.length) { send(list); list = []; last = Date.now() } }
  return {
    flush,
    stop: () => { if (timer) clearTimeout(timer) },
    add: (d: string) => {
      list.push(d)
      if (timer) return
      const since = Date.now() - last
      if (since >= BATCH_MS) flush(); else timer = setTimeout(flush, BATCH_MS - since)
    },
  }
}

// For a hub that takes no parts: one message, and base64 makes it a third bigger.
const MAX_BODY = 20 * 1024 * 1024

// An answer going to the hub in parts: an ack lets one more part go; a cancel stops it.
type Out = { ack(): void; cancel(): void }

// One HTTP request, replayed here. An answer over PART_BYTES goes in parts when the hub
// takes them (outs), so a file of any size gets through.
function request(local: string, m: Extract<HubMsg, { t: 'req' }>, send: (m: MachineMsg) => void, outs: Map<string, Out> | null) {
  const fail = (status: number, text: string) => send({ t: 'res', id: m.id, status, headers: { 'content-type': 'text/plain' }, body: Buffer.from(text).toString('base64') })
  // The artifacts server puts its own links under the path the browser sees.
  const r = http.request(m.art ? {
    host: '127.0.0.1', port: artPort, method: m.method, path: m.path,
    headers: { ...localHeaders(m.headers, m.from), host: `127.0.0.1:${artPort}`, 'x-codinger-base': `/m/${saved.name}`, 'x-codinger-remote': '1' },
  } : {
    host: '127.0.0.1', port, method: m.method, path: m.path,
    headers: { ...localHeaders(m.headers, m.from), host: local, origin: `http://${local}`, 'x-codinger-remote': '1', ...(m.app || (m.from?.kind === 'machine' && m.path.startsWith(APP_PATH)) ? { [APP_HEADER]: '1' } : {}) },
  }, (res) => {
    const headers: Record<string, string> = {}
    for (const h of m.app || m.path.startsWith(APP_PATH) ? [...RES_HEADERS, 'location'] : RES_HEADERS) { const v = res.headers[h]; if (v) headers[h] = String(v) }
    let parts: Buffer[] = [], size = 0, inParts = false, ahead = 0, done = false
    const flush = (end: boolean) => {
      send({ t: 'part', id: m.id, data: Buffer.concat(parts).toString('base64'), ...(end ? { end } : {}) })
      parts = []
      size = 0
      if (!end && ++ahead >= PARTS_AHEAD) res.pause()
    }
    res.on('data', (b: Buffer) => {
      if (done) return
      parts.push(b)
      size += b.length
      if (!inParts && outs && size > PART_BYTES) {
        inParts = true
        send({ t: 'res', id: m.id, status: res.statusCode ?? 502, headers, body: '', more: true })
        outs.set(m.id, { ack: () => { if (--ahead < PARTS_AHEAD) res.resume() }, cancel: () => { done = true; outs.delete(m.id); res.destroy() } })
      }
      if (inParts && size >= PART_BYTES) flush(false)
      // The hub closes the socket on a message over 32 MiB.
      if (!inParts && size > MAX_BODY) {
        done = true
        res.destroy()
        fail(413, `Too big to send through ${hubName(hubUrl())} (the limit is ${MAX_BODY / 1048576} MB). Open it on the machine.`)
      }
    })
    res.on('end', () => {
      if (done) return
      done = true
      if (inParts) { flush(true); outs?.delete(m.id); return }
      send({ t: 'res', id: m.id, status: res.statusCode ?? 502, headers, body: Buffer.concat(parts).toString('base64') })
    })
    res.on('error', () => {
      if (done) return
      done = true
      if (inParts) { send({ t: 'part', id: m.id, data: '', end: true, failed: true }); outs?.delete(m.id) }
      else fail(502, 'The answer broke off')
    })
  })
  r.on('error', (e) => fail(502, e.message))
  if (m.body) r.write(Buffer.from(m.body, 'base64'))
  r.end()
}

// One browser WebSocket, as a local one.
class Chan {
  private ws: WebSocket
  private chan: string
  private send: (m: MachineMsg) => void
  private early: string[] = []  // from the browser before the local socket opened
  private out: string[] = []
  private timer: NodeJS.Timeout | null = null
  private last = 0

  constructor(local: string, m: Extract<HubMsg, { t: 'open' }>, send: (m: MachineMsg) => void, gone: () => void) {
    this.chan = m.chan
    this.send = send
    this.ws = new WebSocket(`ws://${local}${m.path}`, m.protocols, { headers: { ...localHeaders({}, m.from), origin: `http://${local}`, 'x-codinger-remote': '1' } })
    this.ws.on('open', () => { for (const d of this.early) this.ws.send(d); this.early = [] })
    this.ws.on('message', (d) => this.queue(String(d)))
    this.ws.on('close', () => { this.flush(); send({ t: 'close', chan: m.chan }); gone() })
    this.ws.on('error', () => { /* close follows */ })
  }

  in(data: string) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data)
    else if (this.ws.readyState === WebSocket.CONNECTING) this.early.push(data)
  }

  end() { if (this.timer) clearTimeout(this.timer); this.ws.close() }

  // The first message after a quiet spell goes at once; the rest wait for the batch.
  private queue(d: string) {
    this.out.push(d)
    if (this.timer) return
    const since = Date.now() - this.last
    if (since >= BATCH_MS) return this.flush()
    this.timer = setTimeout(() => this.flush(), BATCH_MS - since)
  }

  private flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.out.length) return
    this.send({ t: 'msgs', chan: this.chan, data: this.out })
    this.out = []
    this.last = Date.now()
  }
}

// ---- reaching your other machines -----------------------------------------------

// /api/remote/machines[/<name>[/label|rename]], /api/remote/push/(key|subscribe|unsubscribe), and
// /api/remote/m/<name>/…: on to the hub, with this machine's token.
export async function remoteProxy(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (!saved.token) { res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `This machine is not connected to ${hubName(hubUrl())}` })); return }
  const own = url.pathname.startsWith('/api/remote/machines') || url.pathname.startsWith('/api/remote/push/')
  const target = own ? url.pathname.replace(/^\/api\/remote/, '/_remote') : url.pathname.replace(/^\/api\/remote/, '')
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await new Promise<Buffer>((resolve) => { const b: Buffer[] = []; req.on('data', (d) => b.push(d)); req.on('end', () => resolve(Buffer.concat(b))) })
  // This machine's own page takes its notifications encrypted end to end (remoteNotify).
  if (url.pathname === '/api/remote/push/subscribe' && body) try { keepSub((JSON.parse(String(body)) as { sub?: unknown }).sub) } catch { /* the hub says what is wrong */ }
  const far = own ? null : await throughTunnel(target + url.search, { method: req.method, headers: Object.fromEntries(REQ_HEADERS.flatMap((h) => req.headers[h] ? [[h, String(req.headers[h])]] : [])), body: body ?? null })
  const r = far ?? await fetch(hubUrl() + target + url.search, {
    method: req.method,
    headers: { authorization: `Bearer ${saved.token}`, ...Object.fromEntries(REQ_HEADERS.flatMap((h) => req.headers[h] ? [[h, String(req.headers[h])]] : [])) },
    body: body && new Uint8Array(body),
  }).catch((e: Error) => e)
  if (r instanceof TunnelError) { res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: r.message, e2e: r.why })); return }
  if (r instanceof Error) { res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `Could not reach ${hubUrl()}: ${r.message}` })); return }
  const headers: Record<string, string> = {}
  for (const h of RES_HEADERS) { const v = r.headers.get(h); if (v) headers[h] = v }
  res.writeHead(r.status, headers)
  // A big file comes in parts: on as it comes.
  if (r.body) Readable.fromWeb(r.body as import('node:stream/web').ReadableStream).pipe(res)
  else res.end()
}

// A request to another machine through its encrypted connection. Null: it goes in plain form, as the
// setting allows. An error: it goes nowhere.
async function throughTunnel(target: string, init: { method?: string; headers: Record<string, string>; body: Uint8Array | string | null; signal?: AbortSignal }): Promise<Response | Error | null> {
  const [, name, rest] = /^\/m\/([^/?]+)(\/.*)?$/.exec(target) ?? []
  if (!name) return null
  try {
    const t = await e2ePeer(name)
    return t && await t.fetch(rest ?? '/', init)
  } catch (e) { return e instanceof Error ? e : new Error(String(e)) }
}

// A WebSocket to another machine's TUNNEL_PATH.
function dial(name: string): Promise<Pipe> {
  return new Promise((ok, no) => {
    const ws = new WebSocket(`${hubUrl().replace(/^http/, 'ws')}/m/${name}${TUNNEL_PATH}`, { headers: { authorization: `Bearer ${saved.token}` }, handshakeTimeout: 15_000 })
    const pipe: Pipe = { send: (s) => { if (ws.readyState === WebSocket.OPEN) ws.send(s) }, close: () => ws.close(), onText: () => {}, onClose: () => {} }
    ws.on('open', () => ok(pipe))
    ws.on('message', (d) => pipe.onText(String(d)))
    ws.on('close', () => pipe.onClose())
    ws.on('error', (e) => no(new TunnelError('offline', `Could not reach ${name}: ${e.message}`)))
  })
}

// Your machines, as the hub lists them; kept for a short time.
let listed: { at: number; list: RemoteMachine[] } = { at: 0, list: [] }
async function hubMachines(): Promise<RemoteMachine[]> {
  if (!saved.token) return []
  if (Date.now() - listed.at < 5000) return listed.list
  const r = await hubFetch('/_remote/machines').catch(() => null)
  if (r?.ok) listed = { at: Date.now(), list: await r.json() as RemoteMachine[] }
  return listed.list
}

// A request from this server to one of your other machines (/m/<name>/…) or to the hub itself
// (/_remote/…), with this machine's token: for messages between sessions on two machines
// (server/remotemail.ts). It needs the token only, not the switch: a machine whose remote access
// is off can still reach the others, as its page can.
export async function hubFetch(target: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  if (!saved.token) throw new Error(`This machine is not connected to ${hubName(hubUrl())}. Connect it in Settings → Remote access.`)
  const far = await throughTunnel(target, { method: init.method ?? 'GET', headers: init.body !== undefined ? { 'content-type': 'application/json' } : {}, body: init.body !== undefined ? JSON.stringify(init.body) : null, signal: AbortSignal.timeout(30_000) })
  if (far instanceof Error) throw new Error(`${/^\/m\/([^/]+)/.exec(target)?.[1]}: ${far.message}`)
  if (far) return far
  return fetch(hubUrl() + target, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${saved.token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(30_000),
  }).catch((e: Error & { cause?: Error }) => { throw new Error(`Could not reach ${hubName(hubUrl())}: ${e.cause?.message ?? e.message}`) })
}

// A push notification to each browser that subscribed (remote/src/push.ts), if this machine is connected.
// Why no notification went, or null when one did. A hub from before October 2026 does not say how
// many browsers took it: then a push it took counts as sent.
//
// With end-to-end encryption (server/e2e.ts), the text goes encrypted to each browser that this machine
// has the subscription of. The others get it in plain form at "enabled"; at "required", and for an
// "encrypted only" session (secret), they get no text.
export async function remoteNotify(n: { title: string; body: string; session: string; icon?: string; secret?: boolean }): Promise<string | null> {
  if (!saved.token || !saved.on) return 'this machine is not linked to the Codinger hub, or the link is off'
  const { secret, ...rest } = n
  const note = { ...rest, icon: n.icon ?? iconOf(n.session) }
  const quiet = { title: 'Codinger', body: 'A session needs you', session: n.session }
  try {
    if (e2eLevel() === 'off' && !secret) return said(await sendAll(note))
    const r = await hubFetch('/_remote/push/subs')
    // A hub that does not know this sends the text without the content.
    if (!r.ok) { await r.body?.cancel(); return said(await sendAll(quiet)) }
    const on = new Set((await r.json() as { subs: string[] }).subs)
    const mine = await Promise.all(pushSubs().map(async (s) => ({ s, id: await endpointId(s.endpoint) })))
    const gone = new Set(mine.filter((x) => !on.has(x.id)).map((x) => x.s.endpoint))
    if (gone.size) dropSubs((s) => gone.has(s.endpoint))
    const ours = mine.filter((x) => on.has(x.id)), others = [...on].filter((id) => !ours.some((x) => x.id === id))
    const total = { sent: 0, failed: 0 }
    await Promise.all(ours.map(async ({ s }) => {
      const text = JSON.stringify({ title: note.title.slice(0, 200), body: note.body.slice(0, 500), machine: saved.name, session: note.session, ...(note.icon && note.icon.length <= 2600 ? { icon: note.icon } : {}) } satisfies PushNote)
      const f = await hubFetch('/_remote/push/forward', { method: 'POST', body: { endpoint: s.endpoint, data: Buffer.from(await encrypt(s, new TextEncoder().encode(text))).toString('base64') } })
      const j = await f.json().catch(() => ({})) as { sent?: number }
      if (j.sent) total.sent++; else total.failed++
    }))
    if (others.length) {
      const o = await sendAll({ ...(secret || e2eLevel() === 'required' ? quiet : note), only: others })
      total.sent += o.sent ?? 0; total.failed += o.failed ?? 0
    }
    return said(total)
  } catch (e) { return `the hub did not answer (${e instanceof Error ? e.message : e})` }
}
async function sendAll(body: object): Promise<{ sent?: number; failed?: number }> {
  const r = await hubFetch('/_remote/push/send', { method: 'POST', body })
  if (!r.ok) throw new Error(`${r.status}`)
  return await r.json().catch(() => ({})) as { sent?: number; failed?: number }
}
const said = (j: { sent?: number; failed?: number }) => j.sent === 0 ? j.failed ? `the push service refused it for all ${j.failed} browsers that have notifications on` : 'no browser or phone has notifications on for Codinger' : null

// A WebSocket to /api/remote/m/<name>/…: one to the hub, joined to it.
const wss = new WebSocketServer({ noServer: true })
export async function remoteUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
  if (!saved.token) { socket.destroy(); return }
  const target = new URL(req.url ?? '/', 'http://x').pathname.replace(/^\/api\/remote/, '')
  const [, name, rest] = /^\/m\/([^/]+)(\/.*)$/.exec(target) ?? []
  socket.on('error', () => {})
  let tunnel
  try { tunnel = name ? await e2ePeer(name) : null } catch { socket.destroy(); return }
  if (tunnel) {
    const s = tunnel.socket(rest)
    return wss.handleUpgrade(req, socket, head, (near) => {
      near.on('message', (d) => s.send(String(d)))
      s.onmessage = (e) => near.send(e.data)
      near.on('close', () => s.close())
      s.onclose = () => near.close()
    })
  }
  const far = new WebSocket(`${hubUrl().replace(/^http/, 'ws')}${target}`, { headers: { authorization: `Bearer ${saved.token}` } })
  far.on('error', () => socket.destroy())
  far.on('open', () => wss.handleUpgrade(req, socket, head, (near) => {
    near.on('message', (d) => far.send(String(d)))
    far.on('message', (d) => near.send(String(d)))
    near.on('close', () => far.close())
    far.on('close', () => near.close())
  }))
}
