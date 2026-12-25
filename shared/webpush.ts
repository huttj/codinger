// Web Push's own encryption (RFC 8291, aes128gcm), with WebCrypto only: a payload that only one browser
// can read. The hub uses it (remote/src/push.ts), and so does a machine, for a browser that takes its
// notifications encrypted end to end (server/webpush.ts): the hub then passes on what it cannot read.

// A browser's subscription, as PushSubscription.toJSON() gives it.
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }
// What a notification holds. icon: a small PNG data URL.
export type PushNote = { title: string; body: string; machine: string; session: string; icon?: string }
// The hub's name for a subscription, in its answers to a machine.
export async function endpointId(endpoint: string) { return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))) }

const enc = new TextEncoder()

// RFC 8291: one record, with a key of our own for this message only.
export async function encrypt(sub: Subscription, data: Uint8Array, salt = crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array<ArrayBuffer>> {
  const uaPub = unb64u(sub.keys.p256dh)
  const auth = unb64u(sub.keys.auth)
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey) as ArrayBuffer)
  const ua = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  // The Workers types call `public` `$public`; the runtime takes `public`, as the standard does.
  const ecdh = { name: 'ECDH', public: ua } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0]
  const secret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, as.privateKey, 256))
  const ikm = await hkdf(auth, secret, concat(enc.encode('WebPush: info\0'), uaPub, asPub), 32)
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 0x02: the last record, with no padding.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, new Uint8Array([2]))))
  // The header: the salt, the record size, and our public key as the key id.
  const head = new Uint8Array(16 + 4 + 1 + asPub.length)
  head.set(salt)
  new DataView(head.buffer).setUint32(16, 4096)
  head[20] = asPub.length
  head.set(asPub, 21)
  return concat(head, sealed)
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const k = await crypto.subtle.importKey('raw', ikm as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as Uint8Array<ArrayBuffer>, info: info as Uint8Array<ArrayBuffer> }, k, bytes * 8))
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) { out.set(p, i); i += p.length }
  return out
}

export function b64u(b: Uint8Array) {
  let s = ''
  for (const c of b) s += String.fromCharCode(c)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function unb64u(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
