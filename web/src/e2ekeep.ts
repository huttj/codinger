// What a browser keeps for its encrypted connections (docs/hub-encryption-design.md), in IndexedDB:
// localStorage and cookies hold only text. Used by the page (e2e.ts), its service worker (sw/main.ts)
// and an artifact's frame on its own host (sw/frame.ts), which has a key and a database of its own.
//
// The private key is a CryptoKey that is not extractable: the page can use it and cannot read it.
// Safari 26.6 loses an X25519 key it saves there (the read gives null). Then the browser keeps it
// encrypted by an AES key that is not extractable, which Safari does keep.

import type { Device, E2eLevel } from '../../shared/e2e.ts'
import { newKeyPair, type Bytes, type KeyPair } from '../../shared/noise.ts'
import { TunnelError, type Pipe } from '../../shared/tunnel.ts'

// A machine this browser paired with. level: its setting, as it last said inside the encrypted connection.
export type Pin = Device & { level?: E2eLevel }
// A frame's key for one machine. remote: the machine's public key; until: when it ends.
export type FrameKey = KeptKey & { remote: string; until: number }

export type KeptKey = { pub: Bytes; priv?: CryptoKey; wrap?: CryptoKey; iv?: Bytes; blob?: ArrayBuffer }
const db = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('codinger-e2e', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('kept')
  r.onsuccess = () => ok(r.result)
  r.onerror = () => no(r.error)
})
export async function kept<V>(k: string): Promise<V | undefined> {
  const d = await db()
  try { return await new Promise((ok, no) => { const r = d.transaction('kept').objectStore('kept').get(k); r.onsuccess = () => ok(r.result as V); r.onerror = () => no(r.error) }) } finally { d.close() }
}
export async function keep(k: string, v: unknown) {
  const d = await db()
  try { await new Promise<void>((ok, no) => { const t = d.transaction('kept', 'readwrite'); t.objectStore('kept').put(v, k); t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error) }) } finally { d.close() }
}
export async function openKey(k: KeptKey | undefined): Promise<KeyPair | null> {
  if (!k) return null
  if (k.priv) return { pub: k.pub, priv: k.priv }
  if (!k.wrap || !k.blob || !k.iv) return null
  return { pub: k.pub, priv: await crypto.subtle.unwrapKey('pkcs8', k.blob, k.wrap, { name: 'AES-GCM', iv: k.iv }, 'X25519', false, ['deriveBits']) }
}
// A new key, kept under a name in the form that this browser can keep.
export async function makeKey(name: string): Promise<KeptKey> {
  const a: KeptKey = await newKeyPair()
  // Safari fails here with an error or without one, so read it back.
  try { await keep(name, a); if (await openKey(await kept(name))) return a } catch { /* the other way */ }
  const b = await newKeyPair(true), iv = crypto.getRandomValues(new Uint8Array(12))
  const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'])
  const w: KeptKey = { pub: b.pub, wrap, iv, blob: await crypto.subtle.wrapKey('pkcs8', b.priv, wrap, { name: 'AES-GCM', iv }) }
  await keep(name, w)
  if (!await openKey(await kept(name))) throw new Error('This browser cannot keep a key. Is this a private window?')
  void navigator.storage?.persist?.().catch(() => {})
  return w
}

// A WebSocket to a machine's TUNNEL_PATH, through the host this script is on.
export function dialTo(url: string, machine: string): Promise<Pipe> {
  return new Promise((ok, no) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${url}`)
    const pipe: Pipe = { send: (s) => { if (ws.readyState === WebSocket.OPEN) ws.send(s) }, close: () => ws.close(), onText: () => {}, onClose: () => {} }
    ws.onopen = () => ok(pipe)
    ws.onmessage = (e) => pipe.onText(String(e.data))
    ws.onclose = () => { no(new TunnelError('offline', `${machine} does not answer`)); pipe.onClose() }
  })
}
