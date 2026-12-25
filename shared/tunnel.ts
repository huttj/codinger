// The encrypted connection between a browser and a machine, or two machines
// (docs/hub-encryption-design.md). It goes through the hub as one WebSocket (TUNNEL_PATH on the
// machine) with text frames of base64, so the hub sees sizes and times only. Used by the page, its
// service worker and the server.
//
// First frame: "tunnel1 <handshake>" (IK: both keys are known) or "pair1 <handshake>" (XX). A machine
// that does not take it answers "no <why>"; the hub could write that too, so it is never a reason to
// go on without encryption. After the handshake each frame is one encrypted record:
//   type (1 byte), stream id (4 bytes), data
// Streams carry HTTP requests and WebSockets, many at once.

import { concat, Handshake, type Bytes, type Channel, type KeyPair } from './noise.ts'
import { pairBrowser, pairMachine } from './pairing.ts'
import { cleanInfo, TUNNEL_PATH, type Device, type E2eLevel, type PeerInfo } from './e2e.ts'

// A way to send text to the other side; the owner sets onText and onClose.
export type Pipe = { send(s: string): void; close(): void; onText: (s: string) => void; onClose: () => void }

export { TUNNEL_PATH }

const USE = { tunnel: 'codinger tunnel 1', pair: 'codinger pairing 1' }
const WAIT_MS = 15_000
const PIECE = 60_000        // data in one record
const WINDOW = 1024 * 1024  // sent and not yet read by the other side, for each stream

// offline: the machine does not answer. unknown: it says it does not know this key. off: it says, inside
// the encrypted connection, that its setting is off. closed: it takes no pairing now. failed: the rest.
export type TunnelWhy = 'offline' | 'unknown' | 'off' | 'closed' | 'failed'
export class TunnelError extends Error {
  why: TunnelWhy
  constructor(why: TunnelWhy, message: string) { super(message); this.why = why }
}

const enc = new TextEncoder(), dec = new TextDecoder()
export function toB64(b: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(b.buffer, b.byteOffset, b.length).toString('base64')
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromB64(s: string): Bytes {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'))
  const bin = atob(s), out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// The frames of a pipe, one at a time, for a handshake.
function reader(pipe: Pipe, ms = WAIT_MS) {
  const got: string[] = []
  let closed = false, wake = () => {}
  pipe.onText = (s) => { got.push(s); wake() }
  pipe.onClose = () => { closed = true; wake() }
  return async (forever = false): Promise<string> => {
    const until = Date.now() + ms
    while (!got.length) {
      if (closed) throw new TunnelError('offline', 'The connection closed')
      const left = until - Date.now()
      if (!forever && left <= 0) throw new TunnelError('failed', 'No answer to the encrypted connection. This machine may run an older Codinger: update it there.')
      await new Promise<void>((r) => { const t = forever ? undefined : setTimeout(r, left); wake = () => { clearTimeout(t); r() } })
    }
    const s = got.shift()!
    if (s.startsWith('no ')) {
      const why = s.slice(3)
      throw why === 'unknown' ? new TunnelError('unknown', 'The machine does not know this key any more. Pair again.')
        : why === 'closed' ? new TunnelError('closed', 'The machine takes no pairing now') : new TunnelError('failed', 'The machine refused the encrypted connection')
    }
    return s
  }
}

// ---- the tunnel -------------------------------------------------------------------

const T = { HEAD: 1, DATA: 2, END: 3, ABORT: 4, ACK: 5, TEXT: 6, TEXT_END: 7, STATE: 8 } as const
type Head =
  | { kind: 'http'; method: string; path: string; headers: Record<string, string>; body: boolean }
  | { kind: 'ws'; path: string }
  | { kind: 'res'; status: number; headers: Record<string, string>; gz?: boolean }

export type Req = { method: string; path: string; headers: Record<string, string>; body: AsyncIterable<Uint8Array> | null; signal: AbortSignal }
export type Res = { status: number; headers: Record<string, string>; gz?: boolean; body: AsyncIterable<Uint8Array> | null }
// The part of a WebSocket that Codinger's page uses.
export type Sock = {
  send(s: string): void; close(): void
  onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; onclose: (() => void) | null
}
// What a machine does with what comes in.
export type Handlers = { http(r: Req): Promise<Res>; ws(path: string, s: Sock): void }

type Stream = {
  head?: (h: Head) => void
  sock?: Sock
  text: Bytes[]
  // Coming in: what waits to be read. Its size goes back as an ACK when it is read.
  queue: Bytes[]; ended: boolean; failed: boolean; wakeIn: () => void
  // Going out.
  ahead: number; stopped: boolean; wakeOut: () => void
  abort?: AbortController
}

export class Tunnel {
  private streams = new Map<number, Stream>()
  private next = 1
  private out: Promise<unknown> = Promise.resolve()
  private pipe: Pipe
  private channel: Channel
  private handlers: Handlers | null
  closed = false
  onclose: () => void = () => {}
  // The machine's setting, as it said inside the connection.
  level: E2eLevel | null = null
  private ready: { ok(): void; no(e: Error): void } | null = null

  constructor(pipe: Pipe, channel: Channel, handlers: Handlers | null) {
    this.pipe = pipe
    this.channel = channel
    this.handlers = handlers
    pipe.onText = (s) => {
      let m: Bytes
      try { m = fromB64(s) } catch { return this.close() }
      this.channel.open(m).then((r) => { if (!this.closed) this.take(r) }).catch(() => this.close())
    }
    pipe.onClose = () => this.close()
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.channel.close()
    this.pipe.close()
    this.ready?.no(new TunnelError('failed', 'The encrypted connection closed'))
    for (const id of [...this.streams.keys()]) this.drop(id, true)
    this.onclose()
  }

  private record(type: number, id: number, data: Uint8Array = new Uint8Array()) {
    if (this.closed) return
    const h = new Uint8Array(5)
    h[0] = type
    new DataView(h.buffer).setUint32(1, id)
    // seal takes its nonce now; the frames then go in the same order.
    const sealed = this.channel.seal(concat(h, data))
    this.out = this.out.then(async () => { const m = await sealed; if (!this.closed) this.pipe.send(toB64(m)) }).catch(() => this.close())
  }
  private json(type: number, id: number, v: unknown) {
    const b = enc.encode(JSON.stringify(v))
    if (b.length > PIECE) throw new Error('Too long an address or header')
    this.record(type, id, b)
  }

  private stream(id: number): Stream {
    const s: Stream = { text: [], queue: [], ended: false, failed: false, wakeIn: () => {}, ahead: 0, stopped: false, wakeOut: () => {} }
    this.streams.set(id, s)
    return s
  }
  private drop(id: number, failed = false) {
    const s = this.streams.get(id)
    if (!s) return
    this.streams.delete(id)
    if (failed) { s.failed = true; s.abort?.abort() }
    s.stopped = true
    s.wakeIn(); s.wakeOut()
    s.head?.({ kind: 'res', status: 0, headers: {} })
    const f = s.sock?.onclose
    if (s.sock) { s.sock.onclose = null; f?.() }
  }

  private take(r: Bytes) {
    const type = r[0], id = new DataView(r.buffer, r.byteOffset).getUint32(1), data = r.slice(5)
    if (type === T.STATE) {
      const l = (JSON.parse(dec.decode(data)) as { level?: E2eLevel }).level
      this.level = l === 'enabled' || l === 'required' ? l : 'off'
      this.ready?.ok()
      this.ready = null
      return
    }
    let s = this.streams.get(id)
    if (type === T.HEAD) {
      const h = JSON.parse(dec.decode(data)) as Head
      if (h.kind === 'res') { const f = s?.head; if (s) s.head = undefined; return f?.(h) }
      if (!this.handlers || s) return this.close()
      s = this.stream(id)
      if (h.kind === 'ws') { s.sock = this.sock(id); return this.handlers.ws(h.path, s.sock) }
      return void this.serve(id, s, h, this.handlers)
    }
    if (!s) return   // it ended here already
    switch (type) {
      case T.DATA: s.queue.push(data); return s.wakeIn()
      case T.END: s.ended = true; return s.wakeIn()
      case T.ABORT: return this.drop(id, true)
      case T.ACK: s.ahead -= new DataView(data.buffer).getUint32(0); return s.wakeOut()
      case T.TEXT: s.text.push(data); return
      case T.TEXT_END: { const t = dec.decode(concat(...s.text, data)); s.text = []; return s.sock?.onmessage?.({ data: t }) }
    }
  }

  // What comes in on a stream, read at the reader's pace.
  private async *incoming(id: number, s: Stream): AsyncGenerator<Bytes> {
    for (;;) {
      const b = s.queue.shift()
      if (b) {
        const n = new Uint8Array(4)
        new DataView(n.buffer).setUint32(0, b.length)
        this.record(T.ACK, id, n)
        yield b
      } else if (s.failed) throw new Error('The connection broke off')
      else if (s.ended) return
      else await new Promise<void>((r) => { s.wakeIn = r })
    }
  }
  // False when the other side stopped it.
  private async outgoing(id: number, s: Stream, body: AsyncIterable<Uint8Array>): Promise<boolean> {
    for await (const b of body) for (let i = 0; i < b.length; i += PIECE) {
      while (s.ahead >= WINDOW && !s.stopped) await new Promise<void>((r) => { s.wakeOut = r })
      if (s.stopped) return false
      const p = b.subarray(i, i + PIECE)
      s.ahead += p.length
      this.record(T.DATA, id, p)
    }
    if (s.stopped) return false
    this.record(T.END, id)
    return true
  }

  // One request on the machine.
  private async serve(id: number, s: Stream, h: Extract<Head, { kind: 'http' }>, on: Handlers) {
    s.abort = new AbortController()
    try {
      const r = await on.http({ method: h.method, path: h.path, headers: h.headers, body: h.body ? this.incoming(id, s) : null, signal: s.abort.signal })
      this.json(T.HEAD, id, { kind: 'res', status: r.status, headers: r.headers, ...(r.gz ? { gz: true } : {}) } satisfies Head)
      if (r.body) await this.outgoing(id, s, r.body)
      else this.record(T.END, id)
    } catch { if (!s.stopped) this.record(T.ABORT, id) }
    this.streams.delete(id)
  }

  private sock(id: number): Sock {
    return {
      onopen: null, onmessage: null, onclose: null,
      send: (t) => {
        if (!this.streams.has(id)) return
        const b = enc.encode(t)
        let i = 0
        for (; b.length - i > PIECE; i += PIECE) this.record(T.TEXT, id, b.subarray(i, i + PIECE))
        this.record(T.TEXT_END, id, b.subarray(i))
      },
      close: () => { if (this.streams.has(id)) { this.record(T.ABORT, id); this.drop(id) } },
    }
  }

  // ---- on the side that connects

  async fetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: Uint8Array | ArrayBuffer | Blob | string | null; signal?: AbortSignal | null } = {}): Promise<Response> {
    if (this.closed) throw new TunnelError('offline', 'The encrypted connection closed')
    init.signal?.throwIfAborted()
    const id = this.next++, s = this.stream(id), body = init.body ?? null, method = (init.method ?? 'GET').toUpperCase()
    const head = new Promise<Head>((r) => { s.head = r })
    const stop = () => { if (this.streams.has(id)) { this.record(T.ABORT, id); this.drop(id, true) } }
    init.signal?.addEventListener('abort', stop, { once: true })
    this.json(T.HEAD, id, { kind: 'http', method, path, headers: init.headers ?? {}, body: body != null } satisfies Head)
    if (body != null) void this.outgoing(id, s, pieces(body)).catch(stop)
    const h = await head
    init.signal?.throwIfAborted()
    if (h.kind !== 'res' || !h.status) throw new TunnelError('failed', 'The encrypted connection broke off')
    const it = this.incoming(id, s), done = () => { this.streams.delete(id) }
    const bytes = new ReadableStream<Bytes>({
      pull: async (c) => {
        try { const x = await it.next(); if (x.done) { done(); c.close() } else c.enqueue(x.value) } catch (e) { c.error(e) }
      },
      cancel: stop,
    }, { highWaterMark: 0 })
    if ([204, 205, 304].includes(h.status) || method === 'HEAD') { stop(); return new Response(null, { status: h.status, headers: h.headers }) }
    return new Response(h.gz ? bytes.pipeThrough(new DecompressionStream('gzip')) : bytes, { status: h.status, headers: h.headers })
  }

  socket(path: string): Sock {
    const id = this.next++, s = this.stream(id)
    s.sock = this.sock(id)
    this.json(T.HEAD, id, { kind: 'ws', path } satisfies Head)
    const sock = s.sock
    // After the code that awaits this socket has set its listeners.
    setTimeout(() => { if (this.streams.has(id)) sock.onopen?.() }, 0)
    return sock
  }

  // ---- making one

  // The machine's side: the first frame came. Null when it is refused.
  static async accept(pipe: Pipe, first: string, o: { me: KeyPair; known(pub: string): boolean; level: E2eLevel; handlers(pub: string): Handlers }): Promise<{ tunnel: Tunnel; pub: string } | null> {
    const no = (why: string) => { pipe.send(`no ${why}`); pipe.close(); return null }
    if (!first.startsWith('tunnel1 ')) return no('version')
    let hs: Handshake
    try {
      hs = await Handshake.start({ pattern: 'IK', initiator: false, me: o.me, prologue: USE.tunnel })
      await hs.read(fromB64(first.slice(8)))
    } catch { return no('unknown') }   // made for another key of this machine
    const pub = toB64(hs.remote!)
    if (!o.known(pub)) return no('unknown')
    const answer = await hs.write()
    const t = new Tunnel(pipe, await hs.split(), o.handlers(pub))
    pipe.send(toB64(answer))
    t.json(T.STATE, 0, { level: o.level })
    return { tunnel: t, pub }
  }

  // The side that connects. It is ready when the machine proved its key.
  static async open(pipe: Pipe, o: { me: KeyPair; remote: Bytes }): Promise<Tunnel> {
    try {
      const next = reader(pipe)
      const hs = await Handshake.start({ pattern: 'IK', initiator: true, me: o.me, prologue: USE.tunnel, remote: o.remote })
      pipe.send(`tunnel1 ${toB64(await hs.write())}`)
      // The frames after the answer can come before the channel is there: the reader keeps them.
      const answer = await next()
      try { await hs.read(fromB64(answer)) } catch { throw new TunnelError('failed', 'The machine could not prove its key. Somebody may be in between: nothing was sent.') }
      const channel = await hs.split(), state = await next()
      const t = new Tunnel(pipe, channel, null)
      const ready = new Promise<void>((ok, no) => { t.ready = { ok, no } })
      pipe.onText(state)
      await ready
      if (t.level === 'off') { t.close(); throw new TunnelError('off', 'Encryption is off on the machine') }
      return t
    } catch (e) { pipe.close(); throw e }
  }
}

// One request, through a connection that can break before the answer starts: the machine restarts to
// update itself, or a deploy of the hub closes every connection. A read then goes again, once, when the
// machine is back; any other request does not, as the machine may have done it already. A break after
// the answer started is an error for the reader. Null when open gives no connection.
const AGAIN_MS = [1000, 2000, 4000, 8000, 8000]   // a restart takes some seconds, and longer when it builds the page
const FIRST_TRIES = 3   // of these waits, when the machine was away from the start: it can be off
export async function fetchAgain(open: () => Promise<Tunnel | null>, path: string, init: NonNullable<Parameters<Tunnel['fetch']>[1]>, waits = AGAIN_MS): Promise<Response | null> {
  const read = ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())
  const left = [...waits]
  let sent = 0
  for (;;) {
    let t: Tunnel | null = null
    try {
      t = await open()
      if (!t) return null
      sent++
      return await t.fetch(path, init)
    } catch (e) {
      const broke = e instanceof TunnelError && (t ? e.why === 'failed' || e.why === 'offline' : e.why === 'offline')
      if (!broke || !read || sent > 1 || !left.length || (!sent && waits.length - left.length >= FIRST_TRIES) || init.signal?.aborted) throw e
      const ms = left.shift()!
      await new Promise((r) => setTimeout(r, ms))
      init.signal?.throwIfAborted()
    }
  }
}

async function* pieces(b: Uint8Array | ArrayBuffer | Blob | string): AsyncGenerator<Uint8Array> {
  if (typeof b === 'string') yield enc.encode(b)
  else if (b instanceof Blob) for (let i = 0; i < b.size; i += WINDOW) yield new Uint8Array(await b.slice(i, i + WINDOW).arrayBuffer())
  else yield b instanceof Uint8Array ? b : new Uint8Array(b)
}

// ---- pairing ---------------------------------------------------------------------

// Both sides show the code; each then says if you clicked that the codes match. done: true when both did.
export type Pairing = {
  code: string; peer: PeerInfo; pub: string
  answer(ok: boolean): void
  done: Promise<{ ok: boolean; machines: Device[] }>
}
type Msg = { commit?: string; nonce?: string; reveal?: string; info?: unknown; ok?: boolean; machines?: Device[] }

function talk(pipe: Pipe, next: (forever?: boolean) => Promise<string>, ch: Channel) {
  let out: Promise<unknown> = Promise.resolve()
  return {
    send: (m: Msg) => { const s = ch.seal(enc.encode(JSON.stringify(m))); out = out.then(async () => pipe.send(toB64(await s))).catch(() => {}); return out },
    read: async (forever = false): Promise<Msg> => JSON.parse(dec.decode(await ch.open(fromB64(await next(forever))))),
  }
}
// After the code: my answer goes out at once, and both must say yes.
function settle(pipe: Pipe, t: ReturnType<typeof talk>, base: { code: string; peer: PeerInfo; pub: string }, machines: () => Device[]): Pairing {
  let mine: (ok: boolean) => void
  const my = new Promise<boolean>((r) => { mine = r })
  let sent = false
  const answer = (ok: boolean) => { if (sent) return; sent = true; void t.send({ ok, ...(ok ? { machines: machines() } : {}) }).then(() => mine(ok)) }
  const theirs = t.read(true).catch((): Msg => ({ ok: false }))
  const done = (async () => {
    const no = { ok: false, machines: [] }
    // Their no ends it before you answer; their yes waits for yours.
    const first = await Promise.race([my.then((ok) => ok || no), theirs.then((m) => m.ok === true || no)])
    if (first !== true) return no
    const [a, b] = await Promise.all([my, theirs])
    return a && b.ok === true ? { ok: true, machines: b.machines ?? [] } : no
  })()
  void done.then(() => setTimeout(() => pipe.close(), 500))
  return { ...base, answer, done }
}

// The side you trust already. machines: the machines it knows, for the new device once you said yes.
export async function pairHost(pipe: Pipe, first: string, o: { me: KeyPair; info: PeerInfo; machines(): Device[] }): Promise<Pairing> {
  try {
    if (!first.startsWith('pair1 ')) throw new TunnelError('failed', 'Another version of the pairing')
    const next = reader(pipe), hs = await Handshake.start({ pattern: 'XX', initiator: false, me: o.me, prologue: USE.pair })
    await hs.read(fromB64(first.slice(6)))
    pipe.send(toB64(await hs.write()))
    await hs.read(fromB64(await next()))
    const t = talk(pipe, next, await hs.split()), sas = await pairMachine(hs.hash)
    void t.send({ commit: toB64(sas.commit) })
    const m = await t.read()
    const { reveal, code } = await sas.answer(fromB64(m.nonce ?? ''))
    void t.send({ reveal: toB64(reveal), info: o.info })
    return settle(pipe, t, { code, peer: cleanInfo(m.info), pub: toB64(hs.remote!) }, o.machines)
  } catch (e) { pipe.close(); throw e }
}

// The new browser or machine.
export async function pairGuest(pipe: Pipe, o: { me: KeyPair; info: PeerInfo }): Promise<Pairing> {
  try {
    const next = reader(pipe), hs = await Handshake.start({ pattern: 'XX', initiator: true, me: o.me, prologue: USE.pair })
    pipe.send(`pair1 ${toB64(await hs.write())}`)
    await hs.read(fromB64(await next()))
    pipe.send(toB64(await hs.write()))
    const t = talk(pipe, next, await hs.split())
    const sas = pairBrowser(hs.hash, fromB64((await t.read()).commit ?? ''))
    void t.send({ nonce: toB64(sas.nonce), info: o.info })
    const m = await t.read(), code = await sas.finish(fromB64(m.reveal ?? ''))
    return settle(pipe, t, { code, peer: cleanInfo(m.info), pub: toB64(hs.remote!) }, () => [])
  } catch (e) { pipe.close(); throw e }
}
