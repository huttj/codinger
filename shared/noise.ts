// End-to-end encryption between a browser and a machine, or two machines, through the hub
// (docs/hub-encryption-design.md): the Noise Protocol Framework (https://noiseprotocol.org/noise.html)
// on WebCrypto, so the same code runs in the page, its service worker and Node.
//
// - IK: a tunnel. The side that connects knows the other's public key already.
// - XX: pairing. Neither side knows the other's key; the two then compare a code (shared/pairing.ts).
//
// After the handshake each direction has a key of its own and a counter as its nonce. Messages must
// arrive in order: a changed, repeated, lost or reordered one fails, and ends the channel for good.

export type Bytes = Uint8Array<ArrayBuffer>
export type KeyPair = { pub: Bytes; priv: CryptoKey }
export type Pattern = 'IK' | 'XX'

const S = crypto.subtle
const enc = new TextEncoder()
const EMPTY: Bytes = new Uint8Array()
const TAG = 16
const DH = 32
// The longest Noise message, and the most data one carries.
export const MAX_MESSAGE = 65535
export const MAX_DATA = MAX_MESSAGE - TAG
// A channel ends long before AES-GCM's limits or the counter's; the caller then opens a new one.
const MAX_COUNT = 2 ** 32

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) { out.set(p, i); i += p.length }
  return out
}
export const sha256 = async (...parts: Uint8Array[]): Promise<Bytes> => new Uint8Array(await S.digest('SHA-256', concat(...parts)))
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.reduce((d, x, i) => d | (x ^ b[i]), 0) === 0

// extractable: only to save the key in a form that keeps it (a machine's file; Safari's IndexedDB).
export async function newKeyPair(extractable = false): Promise<KeyPair> {
  const k = await S.generateKey('X25519', extractable, ['deriveBits']) as CryptoKeyPair
  return { pub: new Uint8Array(await S.exportKey('raw', k.publicKey)), priv: k.privateKey }
}

// WebCrypto refuses a public key that gives an all-zero secret.
const dh = async (priv: CryptoKey, pub: Bytes): Promise<Bytes> =>
  new Uint8Array(await S.deriveBits({ name: 'X25519', public: await S.importKey('raw', pub, 'X25519', false, []) }, priv, DH * 8))

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  return new Uint8Array(await S.sign('HMAC', await S.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data))
}
// Noise's HKDF with two outputs.
async function hkdf2(ck: Bytes, ikm: Bytes): Promise<[Bytes, Bytes]> {
  const t = await hmac(ck, ikm)
  const a = await hmac(t, new Uint8Array([1]))
  return [a, await hmac(t, concat(a, new Uint8Array([2])))]
}

// AES-256-GCM with Noise's nonce: 4 zero bytes, then the counter, big-endian.
class Cipher {
  private key: Promise<CryptoKey>
  private n = 0
  constructor(k: Bytes) { this.key = S.importKey('raw', k, 'AES-GCM', false, ['encrypt', 'decrypt']) }
  // Takes the next nonce at the call, so two calls at once never share one.
  private params(ad: Bytes) {
    if (this.n >= MAX_COUNT) throw new Error('This channel has sent too many messages')
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setBigUint64(4, BigInt(this.n++))
    return { name: 'AES-GCM', iv, additionalData: ad }
  }
  async seal(ad: Bytes, data: Bytes): Promise<Bytes> { const p = this.params(ad); return new Uint8Array(await S.encrypt(p, await this.key, data)) }
  async open(ad: Bytes, data: Bytes): Promise<Bytes> { const p = this.params(ad); return new Uint8Array(await S.decrypt(p, await this.key, data)) }
}

const MESSAGES: Record<Pattern, string[][]> = {
  IK: [['e', 'es', 's', 'ss'], ['e', 'ee', 'se']],
  XX: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se']],
}

// One side of a handshake: write and read in turn until `done`, then split().
export class Handshake {
  private ck: Bytes = EMPTY
  private h: Bytes = EMPTY
  private cipher: Cipher | null = null
  private e: KeyPair | null = null
  private re: Bytes | null = null
  private step = 0
  private busy = false
  private dead = false
  private pattern: Pattern
  private initiator: boolean
  private s: KeyPair
  private testE: KeyPair | undefined
  // The other side's public key: given for the IK initiator, else known after its message.
  remote: Bytes | null = null

  private constructor(pattern: Pattern, initiator: boolean, s: KeyPair, testE?: KeyPair) {
    this.pattern = pattern
    this.initiator = initiator
    this.s = s
    this.testE = testE
  }

  // prologue: what both sides must agree on (the use and its version). testE: test vectors only.
  static async start(o: { pattern: Pattern; initiator: boolean; me: KeyPair; prologue: string | Bytes; remote?: Bytes; testE?: KeyPair }): Promise<Handshake> {
    const x = new Handshake(o.pattern, o.initiator, o.me, o.testE)
    const knows = o.pattern === 'IK' && o.initiator
    if (knows !== !!o.remote) throw new Error(knows ? 'The other side\'s key is missing' : 'This handshake takes no key of the other side')
    if (o.remote && o.remote.length !== DH) throw new Error('Not a public key')
    // The name is 32 bytes or shorter for both patterns, so it is padded, not hashed.
    const name = enc.encode(`Noise_${o.pattern}_25519_AESGCM_SHA256`)
    x.h = new Uint8Array(32)
    x.h.set(name)
    x.ck = x.h.slice()
    await x.mixHash(typeof o.prologue === 'string' ? enc.encode(o.prologue) : o.prologue)
    if (o.remote) x.remote = o.remote.slice()
    if (o.pattern === 'IK') await x.mixHash(o.initiator ? x.remote! : o.me.pub)
    return x
  }

  get done() { return this.step === MESSAGES[this.pattern].length }
  // The same on both sides only when nobody is in between.
  get hash(): Bytes { if (!this.done) throw new Error('The handshake is not complete'); return this.h.slice() }

  private async mixHash(d: Bytes) { this.h = await sha256(this.h, d) }
  private async mixKey(ikm: Bytes) { const [ck, k] = await hkdf2(this.ck, ikm); this.ck = ck; this.cipher = new Cipher(k) }
  private async sealAndHash(d: Bytes) { const c = this.cipher ? await this.cipher.seal(this.h, d) : d; await this.mixHash(c); return c }
  private async openAndHash(c: Bytes) { const d = this.cipher ? await this.cipher.open(this.h, c) : c; await this.mixHash(c); return d }
  private async mixDh(t: string) {
    // The first letter is the initiator's key, the second the responder's.
    const [mine, theirs] = this.initiator ? t : [t[1], t[0]]
    await this.mixKey(await dh((mine === 'e' ? this.e! : this.s).priv, (theirs === 'e' ? this.re : this.remote)!))
  }

  // Any failure ends the handshake.
  private async turn<T>(mine: boolean, f: (tokens: string[]) => Promise<T>): Promise<T> {
    if (this.dead || this.busy || this.done || ((this.step % 2 === 0) === this.initiator) !== mine) { this.dead = true; throw new Error('Not this side\'s turn in the handshake') }
    this.busy = true
    try { const r = await f(MESSAGES[this.pattern][this.step]); this.step++; return r }
    catch { this.dead = true; throw new Error('The handshake failed') }
    finally { this.busy = false }
  }

  // The payload of a tunnel's first message can be repeated by the hub: put nothing in it that acts.
  write(payload: Bytes = EMPTY): Promise<Bytes> {
    return this.turn(true, async (tokens) => {
      const out: Bytes[] = []
      for (const t of tokens) {
        if (t === 'e') { this.e = this.testE ?? await newKeyPair(); out.push(this.e.pub); await this.mixHash(this.e.pub) }
        else if (t === 's') out.push(await this.sealAndHash(this.s.pub))
        else await this.mixDh(t)
      }
      out.push(await this.sealAndHash(payload))
      const m = concat(...out)
      if (m.length > MAX_MESSAGE) throw new Error('Too long')
      return m
    })
  }

  read(m: Bytes): Promise<Bytes> {
    return this.turn(false, async (tokens) => {
      if (m.length > MAX_MESSAGE) throw new Error('Too long')
      let i = 0
      const take = (n: number) => { if (i + n > m.length) throw new Error('Too short'); return m.slice(i, i += n) }
      for (const t of tokens) {
        if (t === 'e') { this.re = take(DH); await this.mixHash(this.re) }
        else if (t === 's') this.remote = await this.openAndHash(take(DH + (this.cipher ? TAG : 0)))
        else await this.mixDh(t)
      }
      return await this.openAndHash(m.slice(i))
    })
  }

  // The channel, once. The other side is proved only when its first message opens.
  async split(): Promise<Channel> {
    if (!this.done || this.dead) throw new Error('The handshake is not complete')
    this.dead = true
    const [a, b] = (await hkdf2(this.ck, EMPTY)).map((k) => new Cipher(k))
    return this.initiator ? new Channel(a, b) : new Channel(b, a)
  }
}

export class Channel {
  private out: Cipher
  private in: Cipher
  private last: Promise<unknown> = Promise.resolve()
  private dead = false
  constructor(out: Cipher, input: Cipher) { this.out = out; this.in = input }

  // Send the results in the order of the calls.
  async seal(data: Bytes): Promise<Bytes> {
    if (this.dead) throw new Error('This channel is closed')
    if (data.length > MAX_DATA) throw new Error('Too long for one message')
    return await this.out.seal(EMPTY, data)
  }

  // One at a time, so nothing after a bad message ever comes out.
  open(m: Bytes): Promise<Bytes> {
    const r = this.last.then(async () => {
      if (this.dead) throw new Error('This channel is closed')
      try {
        if (m.length < TAG || m.length > MAX_MESSAGE) throw new Error('Bad length')
        return await this.in.open(EMPTY, m)
      } catch { this.dead = true; throw new Error('A message was changed, repeated or lost: this channel is closed') }
    })
    this.last = r.catch(() => {})
    return r
  }

  close() { this.dead = true }
}
