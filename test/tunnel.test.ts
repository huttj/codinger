// The encrypted connection (shared/tunnel.ts), without the hub: two pipes in memory. Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { newKeyPair, type KeyPair } from '../shared/noise.ts'
import { fetchAgain, pairGuest, pairHost, toB64, Tunnel, type Handlers, type Pairing, type Pipe, type Res } from '../shared/tunnel.ts'

type Wire = { a: Pipe; b: Pipe; first: Promise<string>; log: string[] }
// change: the hub. It can return other text, or null to drop a frame.
function wire(change: (s: string, toB: boolean, n: number) => string | null = (s) => s): Wire {
  const log: string[] = [], n = { a: 0, b: 0 }
  let gotFirst: (s: string) => void
  const first = new Promise<string>((r) => { gotFirst = r })
  const pipe = (): Pipe => ({ send: () => {}, close: () => {}, onText: () => {}, onClose: () => {} })
  const a = pipe(), b = pipe()
  a.send = (s) => { log.push(s); const c = change(s, true, n.a++); if (c != null) setImmediate(() => n.b === -1 ? 0 : seen ? b.onText(c) : (seen = true, gotFirst(c))) }
  b.send = (s) => { log.push(s); const c = change(s, false, n.b++); if (c != null) setImmediate(() => a.onText(c)) }
  let seen = false, closed = false
  a.close = b.close = () => { if (closed) return; closed = true; setImmediate(() => { a.onClose(); b.onClose() }) }
  return { a, b, first, log }
}
const BIG = Buffer.alloc(5 * 1024 * 1024 + 7, 'x1y2z3')
const got: { aborted: boolean; sent: number } = { aborted: false, sent: 0 }
const handlers: Handlers = {
  async http(r): Promise<Res> {
    if (r.path === '/big') return { status: 200, headers: {}, body: Readable.from([BIG]) }
    if (r.path === '/gz') return { status: 200, headers: { 'content-type': 'text/plain' }, gz: true, body: Readable.from([BIG]).pipe(zlib.createGzip()) }
    if (r.path === '/none') return { status: 304, headers: { etag: 'x' }, body: null }
    if (r.path === '/endless') {
      r.signal.addEventListener('abort', () => { got.aborted = true })
      return { status: 200, headers: {}, body: (async function* () { for (;;) { got.sent += 60_000; yield new Uint8Array(60_000) } })() }
    }
    if (r.path === '/break') return { status: 200, headers: {}, body: (async function* () { yield new Uint8Array(5); throw new Error('disk') })() }
    let n = 0
    if (r.body) for await (const c of r.body) n += c.length
    return { status: 201, headers: { 'x-n': String(n) }, body: Readable.from([Buffer.from(`${r.method} ${r.path} ${r.headers.a ?? ''}`)]) }
  },
  ws(path, s) { s.onmessage = (e) => s.send(`${path}:${e.data}`) },
}
async function open(w: Wire, o: { me?: KeyPair; host?: KeyPair; pin?: KeyPair; known?: boolean; level?: 'off' | 'enabled' } = {}) {
  const me = o.me ?? await newKeyPair(), host = o.host ?? await newKeyPair()
  const accepted = w.first.then((f) => Tunnel.accept(w.b, f, { me: host, known: (p) => o.known !== false && p === toB64(me.pub), level: o.level ?? 'enabled', handlers: () => handlers }))
  return { tunnel: await Tunnel.open(w.a, { me, remote: (o.pin ?? host).pub }), accepted }
}

test('requests: many at once, big ones both ways, gzip, no body', async () => {
  const w = wire(), { tunnel: t } = await open(w)
  const all = await Promise.all([t.fetch('/a', { headers: { a: 'h' } }), t.fetch('/big'), t.fetch('/gz'), t.fetch('/up', { method: 'POST', body: BIG }), t.fetch('/up', { method: 'PUT', body: new Blob([BIG]) }), t.fetch('/none')])
  assert.equal(await all[0].text(), 'GET /a h')
  assert.ok(BIG.equals(Buffer.from(await all[1].arrayBuffer())))
  assert.ok(BIG.equals(Buffer.from(await all[2].arrayBuffer())))
  assert.deepEqual([all[3].status, all[3].headers.get('x-n'), all[4].headers.get('x-n')], [201, String(BIG.length), String(BIG.length)])
  assert.equal(all[5].status, 304)
  assert.ok(!w.log.some((s) => s.includes('x1y2z3') || Buffer.from(s, 'base64').includes('x1y2z3')), 'nothing readable on the wire')
})

test('a slow reader holds the sender back, and a cancel stops it', async () => {
  const { tunnel: t } = await open(wire())
  const r = await t.fetch('/endless'), reader = r.body!.getReader()
  await reader.read()
  await new Promise((x) => setTimeout(x, 200))
  assert.ok(got.sent < 1.5 * 1024 * 1024, `${got.sent} bytes sent`)
  await reader.cancel()
  await new Promise((x) => setTimeout(x, 50))
  assert.ok(got.aborted)
  assert.equal(await (await t.fetch('/b')).text(), 'GET /b ')
})

test('an answer that breaks off is an error, not a short answer', async () => {
  const { tunnel: t } = await open(wire())
  await assert.rejects((await t.fetch('/break')).arrayBuffer())
})

test('a WebSocket, also with a message longer than one record', async () => {
  const { tunnel: t } = await open(wire()), s = t.socket('/ws'), long = 'é'.repeat(200_000)
  const m = new Promise<string>((r) => { s.onmessage = (e) => r(e.data) })
  s.send(long)
  assert.equal(await m, `/ws:${long}`)
})

test('refused: an unknown key, the wrong machine, and off', async () => {
  await assert.rejects(open(wire(), { known: false }), { why: 'unknown' })
  await assert.rejects(open(wire(), { pin: await newKeyPair() }), { why: 'unknown' })
  await assert.rejects(open(wire(), { level: 'off' }), { why: 'off' })
})

test('the hub cannot say "off", nor change or repeat a frame', async () => {
  await assert.rejects(open(wire((s, toB) => toB ? s : 'no off')), { why: 'failed' })
  for (const how of ['change', 'repeat', 'drop']) {
    let on = false
    const w = wire((s, toB) => {
      if (toB || !on) return s
      on = false
      if (how === 'repeat') setImmediate(() => w.a.onText(s))
      return how === 'drop' ? null : how === 'change' ? s.slice(0, 9) + (s[9] === 'A' ? 'B' : 'A') + s.slice(10) : s
    })
    const { tunnel: t } = await open(w)
    on = true
    await assert.rejects(Promise.all([1, 2, 3].map(async (n) => (await t.fetch(`/${n}`)).text())), Error, how)
    assert.ok(t.closed, how)
  }
})

async function pair(w: Wire): Promise<[Pairing, Pairing]> {
  const host = w.first.then(async (f) => pairHost(w.b, f, { me: await newKeyPair(), info: { kind: 'machine', name: 'alpha' }, machines: () => [{ kind: 'machine', name: 'beta', pub: 'x', added: 1 }] }))
  return Promise.all([pairGuest(w.a, { me: await newKeyPair(), info: { kind: 'web', name: 'Safari\u202e on iPhone' } }), host])
}
test('pairing: the same code, and both must say yes', async () => {
  const [g, h] = await pair(wire())
  assert.equal(g.code, h.code)
  assert.deepEqual([g.peer.name, h.peer.name], ['alpha', 'Safari on iPhone'])
  g.answer(true); h.answer(true)
  assert.deepEqual([(await g.done).machines.map((m) => m.name), (await h.done).ok], [['beta'], true])
  for (const [a, b] of [[true, false], [false, true]]) {
    const [x, y] = await pair(wire())
    x.answer(a); y.answer(b)
    assert.deepEqual([(await x.done).ok, (await y.done).ok], [false, false])
  }
})
test('pairing: a connection that closes is a no', async () => {
  const w = wire(), [g, h] = await pair(w)
  h.answer(true)
  w.a.close()
  assert.equal((await g.done).ok, false)
  assert.equal((await h.done).ok, false)
})

// A restart of the machine, or a deploy of the hub, closes the connection: here, while the machine works on the answer.
test('a read whose connection closed goes again on a new one, once; a write does not', async () => {
  const slow = async (close: boolean) => {
    const w = wire(), { tunnel } = await open(w)
    const plain = tunnel.fetch.bind(tunnel)
    tunnel.fetch = (p, i) => { const r = plain(p, i); if (close) setImmediate(() => w.a.close()); return r }
    return tunnel
  }
  const from = (closes: boolean[]) => { let n = 0; return { open: () => slow(closes[n++]), get n() { return n } } }
  const ok = from([true, false]), r = await fetchAgain(ok.open, '/big', {}, [1, 1])
  assert.ok(BIG.equals(Buffer.from(await r!.arrayBuffer())))
  assert.equal(ok.n, 2)
  const twice = from([true, true, false])
  await assert.rejects(fetchAgain(twice.open, '/a', {}, [1, 1, 1]), /broke off/)
  assert.equal(twice.n, 2)
  const post = from([true, false])
  await assert.rejects(fetchAgain(post.open, '/up', { method: 'POST', body: 'x' }, [1, 1]), /broke off/)
  assert.equal(post.n, 1)
})
