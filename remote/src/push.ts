// Web Push from the hub, with WebCrypto only: the VAPID key that says the hub sent a push
// (RFC 8292), and the payload encrypted for one browser (RFC 8291, aes128gcm).

import { b64u, encrypt, type Subscription } from '../../shared/webpush.ts'
export type { Subscription }

// The hub's VAPID key pair: the public key as the browser takes it (raw P-256, base64url),
// and the private key as a JWK.
export type Vapid = { pub: string; priv: JsonWebKey }

const enc = new TextEncoder()

export async function newVapid(): Promise<Vapid> {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey) as ArrayBuffer)
  return { pub: b64u(pub), priv: await crypto.subtle.exportKey('jwk', k.privateKey) as JsonWebKey }
}

// Send one push. The status is the push service's: 201 sent, 404 or 410 the subscription is gone.
// payload: text to encrypt here, or bytes that a machine encrypted for this browser already.
export async function sendPush(sub: Pick<Subscription, 'endpoint'> & Partial<Subscription>, payload: string | Uint8Array, vapid: Vapid, contact: string, ttl = 24 * 3600): Promise<number> {
  const body = typeof payload === 'string' ? await encrypt(sub as Subscription, enc.encode(payload)) : payload
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${await jwt(new URL(sub.endpoint).origin, vapid, contact)}, k=${vapid.pub}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttl),
      urgency: 'high',
    },
    body,
  })
  return res.status
}

async function jwt(aud: string, vapid: Vapid, contact: string) {
  const key = await crypto.subtle.importKey('jwk', vapid.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })))
  // WebCrypto signs ECDSA as r || s, the form a JWS takes.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)))
  return `${head}.${claims}.${b64u(sig)}`
}
