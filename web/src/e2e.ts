// End-to-end encryption on the hub's page (docs/hub-encryption-design.md): this browser's key pair, the
// machines it paired with, and its encrypted connections to them. On a machine's own page none of this
// runs: that machine's server makes the connections (server/e2e.ts).
//
// A paired machine is never reached in plain form by itself: when the encrypted connection fails, the
// requests fail, until it works or you click Continue without encryption (goPlain).

import type { Device, E2eLevel, LinkState, PeerInfo } from '../../shared/e2e.ts'
import { newKeyPair, type Bytes, type KeyPair } from '../../shared/noise.ts'
import { fromB64, pairGuest, Tunnel, TunnelError, TUNNEL_PATH, type Pairing, type Pipe, type Sock } from '../../shared/tunnel.ts'

// level: the machine's setting, as it last said inside the encrypted connection.
type Pin = Device & { level?: E2eLevel }
type Ctx = { machines(): { name: string; id?: string }[]; changed(): void; reconnect(machine: string): void }
let ctx: Ctx = { machines: () => [], changed: () => {}, reconnect: () => {} }

// ---- what this browser keeps: IndexedDB, as localStorage and cookies hold only text -------------
//
// The private key is a CryptoKey that is not extractable: the page can use it and cannot read it.
// Safari 26.6 loses an X25519 key it saves there (the read gives null). Then the browser keeps it
// encrypted by an AES key that is not extractable, which Safari does keep.

type KeptKey = { pub: Bytes; priv?: CryptoKey; wrap?: CryptoKey; iv?: Bytes; blob?: ArrayBuffer }
const db = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('codinger-e2e', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('kept')
  r.onsuccess = () => ok(r.result)
  r.onerror = () => no(r.error)
})
async function kept<V>(k: string): Promise<V | undefined> {
  const d = await db()
  try { return await new Promise((ok, no) => { const r = d.transaction('kept').objectStore('kept').get(k); r.onsuccess = () => ok(r.result as V); r.onerror = () => no(r.error) }) } finally { d.close() }
}
async function keep(k: string, v: unknown) {
  const d = await db()
  try { await new Promise<void>((ok, no) => { const t = d.transaction('kept', 'readwrite'); t.objectStore('kept').put(v, k); t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error) }) } finally { d.close() }
}
async function openKey(k: KeptKey | undefined): Promise<KeyPair | null> {
  if (!k) return null
  if (k.priv) return { pub: k.pub, priv: k.priv }
  if (!k.wrap || !k.blob || !k.iv) return null
  return { pub: k.pub, priv: await crypto.subtle.unwrapKey('pkcs8', k.blob, k.wrap, { name: 'AES-GCM', iv: k.iv }, 'X25519', false, ['deriveBits']) }
}
async function makeKey(): Promise<KeyPair> {
  const a = await newKeyPair()
  // Safari fails here with an error or without one, so read it back.
  try { await keep('key', a satisfies KeptKey); const back = await openKey(await kept('key')); if (back) return back } catch { /* the other way */ }
  const b = await newKeyPair(true), iv = crypto.getRandomValues(new Uint8Array(12))
  const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'])
  await keep('key', { pub: b.pub, wrap, iv, blob: await crypto.subtle.wrapKey('pkcs8', b.priv, wrap, { name: 'AES-GCM', iv }) } satisfies KeptKey)
  const back = await openKey(await kept('key'))
  if (!back) throw new Error('This browser cannot keep a key. Is this a private window?')
  void navigator.storage?.persist?.().catch(() => {})
  return back
}

let key: KeyPair | null = null
let pins: Pin[] = []
// Before the first connection: the machines this browser paired with. An error here stops the start:
// the page must not take a paired machine for one that is not.
export async function startE2e(c: Ctx) {
  ctx = c
  if (!window.isSecureContext || !window.indexedDB) return
  pins = await kept<Pin[]>('machines') ?? []
  key = await openKey(await kept('key'))
  if (!key && pins.length) lostKey = true
}
// The list of machines is there and the key is not.
let lostKey = false
const savePins = () => keep('machines', pins)

const idOf = (machine: string) => ctx.machines().find((m) => m.name === machine)?.id
const pinOf = (machine: string) => { const id = idOf(machine); return (id && pins.find((p) => p.id === id)) || pins.find((p) => p.name === machine) }
export const paired = (machine: string) => !!pinOf(machine)

// ---- the state of each machine, for the lock ------------------------------------------------

const links = new Map<string, LinkState & { why?: string }>()
const plainOk = new Set<string>()
const needs = new Set<string>()        // machines that take only encrypted connections, and this browser is not paired
const levels = new Map<string, E2eLevel>()
const set = (m: string, l: LinkState & { why?: string }) => { const o = links.get(m); if (o?.lock !== l.lock || o.problem !== l.problem) { links.set(m, l); ctx.changed() } }
export const mustPair = (machine: string) => needs.has(machine) && !paired(machine)
export const setMustPair = (machine: string) => { if (!needs.has(machine)) { needs.add(machine); ctx.changed() } }
export const hears = (machine: string, level: E2eLevel | undefined) => { needs.delete(machine); if (level) levels.set(machine, level); else levels.delete(machine) }
export const lastLevel = (machine: string) => levels.get(machine) ?? pinOf(machine)?.level
// Undefined: encryption is not in use here, so there is nothing to show.
export function browserLock(machine: string): (LinkState & { why?: string }) | undefined {
  if (mustPair(machine)) return { lock: 'failed', why: 'pair', problem: 'This machine takes only encrypted connections.' }
  if (paired(machine) && !plainOk.has(machine)) return links.get(machine) ?? { lock: 'locked' }
  return pins.length || (levels.get(machine) ?? 'off') !== 'off' ? { lock: 'open' } : undefined
}
export function goPlain(machine: string) { plainOk.add(machine); links.delete(machine); ctx.changed(); ctx.reconnect(machine) }
export function goEncrypted(machine: string) { plainOk.delete(machine); links.delete(machine); ctx.changed(); ctx.reconnect(machine) }

// ---- the encrypted connections ----------------------------------------------------------------

function dial(machine: string): Promise<Pipe> {
  return new Promise((ok, no) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/m/${machine}${TUNNEL_PATH}`)
    const pipe: Pipe = { send: (s) => { if (ws.readyState === WebSocket.OPEN) ws.send(s) }, close: () => ws.close(), onText: () => {}, onClose: () => {} }
    ws.onopen = () => ok(pipe)
    ws.onmessage = (e) => pipe.onText(String(e.data))
    ws.onclose = () => { no(new TunnelError('offline', `${machine} does not answer`)); pipe.onClose() }
  })
}

const DAY = 24 * 3600_000
const tunnels = new Map<string, Promise<Tunnel>>()
// Null: go in plain form (not paired, encryption is off there, or you said so).
async function tunnelTo(machine: string): Promise<Tunnel | null> {
  const pin = pinOf(machine)
  if (!pin || plainOk.has(machine)) return null
  const have = tunnels.get(machine)
  if (have) {
    const t = await have.catch(() => null)
    if (t && !t.closed) return t
    const now = tunnels.get(machine)
    if (now && now !== have) return await now
  }
  const p = (async () => {
    if (!key) throw new TunnelError('unknown', 'This browser lost its key. Pair it again.')
    return await Tunnel.open(await dial(machine), { me: key, remote: fromB64(pin.pub) })
  })()
  tunnels.set(machine, p)
  try {
    const t = await p, end = setTimeout(() => t.close(), DAY)
    t.onclose = () => clearTimeout(end)
    set(machine, { lock: 'locked' })
    if (t.level && t.level !== pin.level) { pin.level = t.level; void savePins() }
    void peers(t)
    return t
  } catch (e) {
    if (tunnels.get(machine) === p) tunnels.delete(machine)
    const why = e instanceof TunnelError ? e.why : 'failed'
    // The machine said it inside the encrypted connection, so nobody in between did.
    if (why === 'off') { set(machine, { lock: 'open' }); plainOk.add(machine); return null }
    if (why !== 'offline') set(machine, { lock: 'failed', why, problem: (e as Error).message })
    throw e
  }
}
// "Encryption is off there" holds until the machine says another level (its hello).
export const levelSays = (machine: string, level: E2eLevel) => { if (level !== 'off' && plainOk.has(machine) && pinOf(machine)?.level === 'off') goEncrypted(machine) }

// Your other machines' keys, from one this browser trusts: one pairing is enough for all.
async function peers(t: Tunnel) {
  const r = await t.fetch('/api/remote/e2e/peers').catch(() => null)
  if (!r?.ok) return void r?.body?.cancel()
  learn(await r.json() as Device[])
}
function learn(list: Device[]) {
  let n = false
  for (const d of list) {
    if (d?.kind !== 'machine' || typeof d.pub !== 'string') continue
    const same = pins.find((p) => p.pub === d.pub)
    if (same) { if ((d.id && d.id !== same.id) || d.name !== same.name) { same.name = d.name; if (d.id) same.id = d.id; n = true } continue }
    // Another key for a machine this browser knows: only a new pairing changes it.
    if (pins.some((p) => p.name === d.name || (d.id && p.id === d.id))) continue
    pins.push({ kind: 'machine', name: d.name, pub: d.pub, added: Date.now(), ...(d.id ? { id: d.id } : {}) })
    n = true
    ctx.reconnect(d.name)
  }
  if (n) { void savePins(); ctx.changed() }
}

const TO = /^\/m\/([a-z0-9-]{1,40})(\/.*)$/
// In place of fetch() for every request to a machine (store.ts: urlOf, media): through the encrypted
// connection when there is one. An address of this page's own server goes as it is.
export async function mfetch(url: string, init: RequestInit = {}): Promise<Response> {
  const m = TO.exec(url)
  const t = m && await tunnelTo(m[1])
  if (!t) return await fetch(url, init)
  const headers = Object.fromEntries(new Headers(init.headers))
  if (init.body instanceof Blob && init.body.type && !headers['content-type']) headers['content-type'] = init.body.type
  return await t.fetch(m![2], { method: init.method, headers, body: init.body as Blob | string | Uint8Array | null | undefined, signal: init.signal })
}
// A machine's WebSocket (store.ts, connect).
export async function msocket(base: string, path: string): Promise<Sock> {
  const m = TO.exec(base + path)
  const t = m && await tunnelTo(m[1])
  return t ? t.socket(m![2]) : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}${path}`) as Sock
}

// ---- pairing this browser -----------------------------------------------------------------------

function browserName(): string {
  const u = navigator.userAgent
  const b = /Edg\//.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : 'A browser'
  const ipad = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const d = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || ipad ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : ''
  const app = matchMedia('(display-mode: standalone)').matches ? ' app' : ''
  return `${b}${app}${d ? ` on ${d}` : ''}`
}

export type BrowserPairing = { machine: string; code?: string; answered?: boolean; problem?: string; done?: boolean }
let pairing: (BrowserPairing & { p?: Pairing; stop?: boolean }) | null = null
export const browserPairing = (): BrowserPairing | null => pairing
export function cancelPairing() { if (pairing) { pairing.stop = true; pairing.p?.answer(false) } pairing = null; ctx.changed() }
export function answerPairing(ok: boolean) { if (!pairing?.p || pairing.answered) return; pairing.answered = true; pairing.p.answer(ok); ctx.changed() }
export async function pairWith(machine: string) {
  cancelPairing()
  const g: NonNullable<typeof pairing> = pairing = { machine }
  ctx.changed()
  const until = Date.now() + 5 * 60_000
  try {
    if (!key) { key = await makeKey(); lostKey = false }
  } catch (e) { g.problem = (e as Error).message; return ctx.changed() }
  // The machine takes a pairing only after your click there: ask until then.
  while (!g.stop && Date.now() < until) {
    try {
      const p = await pairGuest(await dial(machine), { me: key, info: { kind: 'web', name: browserName() } satisfies PeerInfo })
      if (g.stop) return p.answer(false)
      g.p = p; g.code = p.code; g.problem = undefined
      ctx.changed()
      const r = await p.done
      if (g.stop) return
      g.p = undefined
      if (!r.ok) { g.code = undefined; g.answered = false; g.problem = 'The pairing did not complete. No key was saved.'; return ctx.changed() }
      // Its id: from the hub's list, as that is what the page looks a machine up by.
      const id = idOf(machine)
      pins = [...pins.filter((x) => x.name !== machine && x.pub !== p.pub && !(id && x.id === id)), { kind: 'machine', name: machine, pub: p.pub, added: Date.now(), ...(id ? { id } : {}) }]
      await savePins()
      needs.delete(machine)
      learn(r.machines)
      g.done = true
      goEncrypted(machine)
      return
    } catch (e) {
      g.problem = e instanceof TunnelError && e.why === 'closed' ? undefined : (e as Error).message
      ctx.changed()
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
  if (!g.stop) { g.problem = 'No pairing in 5 minutes. Start it again.'; ctx.changed() }
}
export const thisKey = () => key
export const keyIsLost = () => lostKey
