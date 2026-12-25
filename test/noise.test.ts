// The encryption of remote access (shared/noise.ts, shared/pairing.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Handshake, MAX_DATA, newKeyPair, type Bytes, type Channel, type KeyPair, type Pattern } from '../shared/noise.ts'
import { pairBrowser, pairMachine } from '../shared/pairing.ts'

type Vector = { protocol_name: string; init_prologue: string; init_static: string; init_ephemeral: string; init_remote_static?: string; resp_prologue: string; resp_static: string; resp_ephemeral: string; handshake_hash: string; messages: { payload: string; ciphertext: string }[] }
const { vectors } = JSON.parse(fs.readFileSync(new URL('noise-vectors.json', import.meta.url), 'utf8')) as { vectors: Vector[] }
const un = (h: string): Bytes => new Uint8Array(Buffer.from(h, 'hex'))
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const text = (s: string): Bytes => new Uint8Array(Buffer.from(s))
const str = (b: Uint8Array) => Buffer.from(b).toString()

// A key pair from a raw private key.
async function pairOf(raw: string): Promise<KeyPair> {
  const priv = await crypto.subtle.importKey('pkcs8', un('302e020100300506032b656e04220420' + raw), 'X25519', true, ['deriveBits'])
  const { x } = await crypto.subtle.exportKey('jwk', priv)
  return { priv, pub: new Uint8Array(Buffer.from(x!, 'base64url')) }
}

const P = 'test 1'
async function connect(pattern: Pattern, a: KeyPair, b: KeyPair, o: { pin?: Bytes; pa?: string; pb?: string } = {}) {
  const i = await Handshake.start({ pattern, initiator: true, me: a, prologue: o.pa ?? P, ...(pattern === 'IK' ? { remote: o.pin ?? b.pub } : {}) })
  const r = await Handshake.start({ pattern, initiator: false, me: b, prologue: o.pb ?? P })
  const sent: Bytes[] = []
  for (let from = i, to = r; !i.done || !r.done; [from, to] = [to, from]) { const m = await from.write(); sent.push(m); await to.read(m) }
  const hashes = [i.hash, r.hash]
  return { i, r, sent, hashes, ci: await i.split(), cr: await r.split() }
}
const refused = (p: Promise<unknown>) => assert.rejects(p, /failed|closed/)

for (const v of vectors) test(`published vector: ${v.protocol_name}`, async () => {
  const pattern = v.protocol_name.split('_')[1] as Pattern
  const i = await Handshake.start({ pattern, initiator: true, me: await pairOf(v.init_static), testE: await pairOf(v.init_ephemeral), prologue: un(v.init_prologue), ...(v.init_remote_static ? { remote: un(v.init_remote_static) } : {}) })
  const r = await Handshake.start({ pattern, initiator: false, me: await pairOf(v.resp_static), testE: await pairOf(v.resp_ephemeral), prologue: un(v.resp_prologue) })
  let ci: Channel | null = null, cr: Channel | null = null
  for (const [n, m] of v.messages.entries()) {
    const fromI = n % 2 === 0
    if (!i.done) {
      const c = await (fromI ? i : r).write(un(m.payload))
      assert.equal(hex(c), m.ciphertext)
      assert.equal(hex(await (fromI ? r : i).read(c)), m.payload)
      continue
    }
    if (!ci || !cr) {
      assert.equal(hex(i.hash), v.handshake_hash)
      assert.equal(hex(r.hash), v.handshake_hash)
      ci = await i.split(); cr = await r.split()
    }
    const c: Bytes = await (fromI ? ci : cr).seal(un(m.payload))
    assert.equal(hex(c), m.ciphertext)
    assert.equal(hex(await (fromI ? cr : ci).open(c)), m.payload)
  }
  assert.ok(ci, 'the vector has messages after the handshake')
})

test('a tunnel: both directions, many at once, and each side knows the other', async () => {
  const a = await newKeyPair(), b = await newKeyPair(), t = await connect('IK', a, b)
  assert.equal(hex(t.r.remote!), hex(a.pub))
  const all = await Promise.all(Array.from({ length: 50 }, (_, n) => t.ci.seal(text(`m${n}`))))
  assert.deepEqual((await Promise.all(all.map((m) => t.cr.open(m)))).map(str), Array.from({ length: 50 }, (_, n) => `m${n}`))
  assert.equal(str(await t.ci.open(await t.cr.seal(text('back')))), 'back')
  await assert.rejects(t.ci.seal(new Uint8Array(MAX_DATA + 1)), /Too long/)
})

test('a changed message closes the channel, also for the good ones after it', async () => {
  const t = await connect('IK', await newKeyPair(), await newKeyPair())
  const [m0, m1] = [await t.ci.seal(text('pay 1')), await t.ci.seal(text('pay 2'))]
  m0[2] ^= 1
  const r = await Promise.allSettled([t.cr.open(m0), t.cr.open(m1)])
  assert.deepEqual(r.map((x) => x.status), ['rejected', 'rejected'])
  await assert.rejects(t.cr.seal(text('x')), /closed/)
})

test('a repeated, skipped, swapped, cut or reflected message is refused', async () => {
  const fresh = async () => { const t = await connect('IK', await newKeyPair(), await newKeyPair()); return { ...t, m: [await t.ci.seal(text('one')), await t.ci.seal(text('two'))] } }
  let t = await fresh(); await t.cr.open(t.m[0]); await refused(t.cr.open(t.m[0]))
  t = await fresh(); await refused(t.cr.open(t.m[1]))
  t = await fresh(); await refused(t.cr.open(t.m[0].slice(0, -1)))
  t = await fresh(); await refused(t.cr.open(new Uint8Array(3)))
  t = await fresh(); await refused(t.ci.open(t.m[0]))
})

test('a recorded tunnel cannot be played again', async () => {
  const a = await newKeyPair(), b = await newKeyPair(), t = await connect('IK', a, b)
  const act = await t.ci.seal(text('delete all'))
  const again = await Handshake.start({ pattern: 'IK', initiator: false, me: b, prologue: P })
  await again.read(t.sent[0])   // the first message alone can be repeated, and does nothing
  await again.write()
  await refused((await again.split()).open(act))
})

test('a wrong key: another machine cannot answer, and a changed handshake fails', async () => {
  const a = await newKeyPair(), real = await newKeyPair(), other = await newKeyPair()
  await refused(connect('IK', a, other, { pin: real.pub }))
  await refused(connect('IK', a, real, { pb: 'test 2' }))
  const i = await Handshake.start({ pattern: 'IK', initiator: true, me: a, prologue: P, remote: real.pub })
  const r = await Handshake.start({ pattern: 'IK', initiator: false, me: real, prologue: P })
  const m = await i.write(); m[40] ^= 1
  await refused(r.read(m))
  await assert.rejects(r.write(), /turn/)
  await assert.rejects(r.split(), /not complete/)
  // A key that gives the same secret for everybody.
  const z = await Handshake.start({ pattern: 'IK', initiator: false, me: real, prologue: P })
  await refused(z.read(new Uint8Array(96)))
})

async function codes(hBrowser: Bytes, hMachine: Bytes) {
  const m = await pairMachine(hMachine), b = pairBrowser(hBrowser, m.commit), a = await m.answer(b.nonce)
  return { machine: a.code, browser: () => b.finish(a.reveal), m, b, a }
}

test('pairing: both show the same 6 digits, and each has the other\'s key', async () => {
  const a = await newKeyPair(), b = await newKeyPair(), t = await connect('XX', a, b), c = await codes(t.hashes[0], t.hashes[1])
  assert.match(c.machine, /^\d{6}$/)
  assert.equal(await c.browser(), c.machine)
  assert.equal(hex(t.i.remote!), hex(b.pub))
  assert.equal(hex(t.r.remote!), hex(a.pub))
  await assert.rejects(c.m.answer(c.b.nonce), /second/)
})

test('pairing: somebody in between gives different codes', async () => {
  const mid = await newKeyPair()
  let same = 0
  for (let n = 0; n < 20; n++) {
    const left = await connect('XX', await newKeyPair(), mid), right = await connect('XX', mid, await newKeyPair())
    // The one in between runs the protocol correctly with each side.
    const x = await codes(left.hashes[0], left.hashes[1]), y = await codes(right.hashes[0], right.hashes[1])
    if (await x.browser() === y.machine) same++
    // Passing the machine's values on does not work: they are tied to the other handshake.
    await assert.rejects((await codes(left.hashes[0], right.hashes[1])).browser(), /commitment/)
  }
  assert.ok(same <= 1)
})

test('pairing: a value chosen after the browser\'s is refused', async () => {
  const t = await connect('XX', await newKeyPair(), await newKeyPair()), m = await pairMachine(t.hashes[1]), b = pairBrowser(t.hashes[0], m.commit)
  await assert.rejects(b.finish(crypto.getRandomValues(new Uint8Array(32))), /commitment/)
})
