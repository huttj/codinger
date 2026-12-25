// End-to-end encryption through the hub, this machine's end (docs/hub-encryption-design.md): its key
// pair, its setting, the browsers and machines you paired, pairing, and the encrypted connections
// that come in and go out. server/remote.ts passes the hub's traffic here.
//
// Only a page on this machine, or one with an encrypted connection and the right to manage this
// machine, may see or change any of it (server/index.ts, mayE2e).

import path from 'node:path'
import zlib from 'node:zlib'
import { isPub, cleanInfo, type Device, type E2eLevel, type E2eState, type GuestPairing, type HostPairing, type LinkState, type PeerInfo } from '../shared/e2e.ts'
import { newKeyPair, type Bytes, type KeyPair } from '../shared/noise.ts'
import { fromB64, pairGuest, pairHost, toB64, Tunnel, TunnelError, type Handlers, type Pairing, type Pipe } from '../shared/tunnel.ts'
import type { Subscription } from '../shared/webpush.ts'
import type { Caller } from '../shared/remote.ts'
import { DATA } from './store.ts'
import { readSafe, writeSafe } from './safefile.ts'

const FILE = path.join(DATA, 'e2e.json')
const PAIR_MS = 5 * 60_000
const TRIES = 3
const DAY = 24 * 3600_000
const SEEN_MS = 10 * 60_000

// A key that a paired browser vouched for (by: that browser's key): an artifact's frame, which may read
// artifacts here and nothing else (what: 'artifacts'), or a local app's, which may use that app and
// nothing else (what: the app's id), until a time.
type Grant = { pub: string; by: string; what: string; until: number }
const GRANT_MS = 12 * 3600_000

type Saved = { subs: Subscription[]; grants: Grant[]; level: E2eLevel; key?: { pub: string; pkcs8: string }; devices: Device[]; removed: { pub: string; at: number }[] }
const saved: Saved = { level: 'off', subs: [], grants: [], devices: [], removed: [], ...readSafe<Partial<Saved>>(FILE) }
const save = () => writeSafe(FILE, JSON.stringify(saved, null, 1), { mode: 0o600, keep: true })

type Ctx = {
  name(): string
  id(): Promise<string | undefined>       // this machine's id on the hub
  changed(): void                         // tell the pages
  dial(machine: string): Promise<Pipe>    // a WebSocket to another machine's TUNNEL_PATH
  // What comes in through an encrypted connection. only: 'artifacts', or a local app's id.
  handlers(from: Caller, only: string | undefined, key: string): Handlers
  dropPlain(): void                       // end the plain connections that are open
  full(d: Device): boolean                // this machine shares everything with that machine
  online(): Promise<string[]>             // the other machines that are on line
}
let ctx: Ctx

let key: Promise<KeyPair> | null = null
const me = () => key ??= (async () => {
  if (saved.key) return { pub: fromB64(saved.key.pub), priv: await crypto.subtle.importKey('pkcs8', fromB64(saved.key.pkcs8), 'X25519', false, ['deriveBits']) }
  const k = await newKeyPair(true)
  saved.key = { pub: toB64(k.pub), pkcs8: toB64(new Uint8Array(await crypto.subtle.exportKey('pkcs8', k.priv))) }
  save()
  return k
})()

export const e2eLevel = () => saved.level
const device = (pub: string) => saved.devices.find((d) => d.pub === pub)
const grantOf = (pub: string) => saved.grants.find((g) => g.pub === pub && g.until > Date.now() && device(g.by))
const machineNamed = (name: string) => saved.devices.find((d) => d.kind === 'machine' && d.name === name)

let host: (HostPairing & { tries: number; pairing?: Pairing; busy?: boolean }) | null = null
let guest: (GuestPairing & { pairing?: Pairing; stop?: boolean }) | null = null
let hostTimer: NodeJS.Timeout | undefined
// What each other machine's last connection said.
const links = new Map<string, LinkState>()
// Machines you go on to without encryption, until this server stops (never at "required").
const plainOk = new Set<string>()

const told = () => ctx.changed()
export async function startE2e(c: Ctx) {
  ctx = c
  await me()
  setInterval(() => void syncAll(), SEEN_MS).unref()
  setTimeout(() => void syncAll(), 10_000).unref()
}

export function e2eState(): E2eState {
  const names = [...new Set([...links.keys(), ...saved.devices.filter((d) => d.kind === 'machine').map((d) => d.name)])]
  return {
    level: saved.level, name: ctx.name(), pub: saved.key?.pub ?? '', devices: saved.devices,
    ...(host ? { host: { until: host.until, ...(host.code ? { code: host.code, guest: host.guest } : {}), ...(host.answered ? { answered: true } : {}), ...(host.problem ? { problem: host.problem } : {}) } } : {}),
    ...(guest ? { guest: { machine: guest.machine, code: guest.code, answered: guest.answered, problem: guest.problem, done: guest.done } } : {}),
    links: saved.level === 'off' ? {} : Object.fromEntries(names.map((n) => [n, plainOk.has(n) || !machineNamed(n) ? { lock: 'open' } : links.get(n) ?? { lock: 'locked' }])),
  }
}

export function setLevel(l: unknown) {
  if (l !== 'off' && l !== 'enabled' && l !== 'required') throw new Error('No such level')
  if (l === saved.level) return
  const was = saved.level
  saved.level = l
  save()
  // The old connections follow the old rule: everything connects again. From off to enabled too, so
  // that a paired browser changes to its encrypted connection.
  for (const t of open.values()) for (const x of t) x.close()
  for (const t of outgoing.values()) void t.then((x) => x.close()).catch(() => {})
  outgoing.clear(); links.clear()
  if (l === 'required') plainOk.clear()
  if (l === 'off') { closeHost(); guest = null }
  told()
  if (l === 'required' || was === 'off') ctx.dropPlain()
  void syncAll()
}

// ---- coming in ----------------------------------------------------------------------

const open = new Map<string, Set<Tunnel>>()   // by the public key

// A new WebSocket to TUNNEL_PATH, with its first frame. from: who the hub says it is.
export async function e2eIncoming(pipe: Pipe, first: string, from?: Caller) {
  if (first.startsWith('pair1 ')) return hostPairing(pipe, first, from)
  const r = await Tunnel.accept(pipe, first, {
    me: await me(), known: (pub) => !!device(pub) || !!grantOf(pub), level: saved.level,
    // The key says who asks, not the hub. The page's own list of machines is read by id, so a
    // machine without one (an older hub) gets no more than its sharing settings give to nobody.
    handlers: (pub) => { const g = grantOf(pub), d = device(g ? g.by : pub)!; return ctx.handlers(d.kind === 'web' ? { kind: 'web', email: '' } : { kind: 'machine', id: d.id ?? '', name: d.name }, g?.what, d.pub) },
  }).catch(() => { pipe.close(); return null })
  if (!r) return
  const set = open.get(r.pub) ?? new Set()
  open.set(r.pub, set.add(r.tunnel))
  const g = grantOf(r.pub)
  const end = setTimeout(() => r.tunnel.close(), g ? g.until - Date.now() : DAY)
  end.unref()
  r.tunnel.onclose = () => { clearTimeout(end); set.delete(r.tunnel) }
  const d = device(r.pub)
  if (g) return
  // Removed while the handshake ran.
  if (!d) return r.tunnel.close()
  if (Date.now() - (d.seen ?? 0) > SEEN_MS) { d.seen = Date.now(); save(); told() }
}

// A key for a frame, asked for by the paired browser that shows it. The caller of the request is known
// by its kind only, so the browser's own key comes from its connection (server/remote.ts).
export function grant(by: string, pub: unknown, what: string): { until: number } {
  if (!device(by) || !isPub(pub) || device(pub)) throw new Error('Not a key')
  const until = Date.now() + GRANT_MS
  saved.grants = [...saved.grants.filter((g) => g.until > Date.now() && g.pub !== pub), { pub, by, what, until }].slice(-200)
  save()
  return { until }
}

// Browsers that take their notifications encrypted end to end (server/webpush.ts): their subscriptions,
// which came through an encrypted connection or from this machine's own page. The same on all your machines.
export const pushSubs = () => saved.subs
export function keepSub(x: unknown): boolean {
  const s = x as Subscription
  if (typeof s?.endpoint !== 'string' || !s.endpoint.startsWith('https://') || s.endpoint.length > 1000 || typeof s.keys?.p256dh !== 'string' || typeof s.keys.auth !== 'string') return false
  const old = saved.subs.find((y) => y.endpoint === s.endpoint)
  if (old && old.keys.p256dh === s.keys.p256dh && old.keys.auth === s.keys.auth) return false
  saved.subs = [...saved.subs.filter((y) => y.endpoint !== s.endpoint), { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }].slice(-50)
  save()
  return true
}
export function dropSubs(gone: (s: Subscription) => boolean) {
  const left = saved.subs.filter((s) => !gone(s))
  if (left.length !== saved.subs.length) { saved.subs = left; save() }
}

// Is what goes to that machine encrypted? For an "encrypted only" session (server/remotemail.ts).
export const e2eReaches = async (name: string) => !!await e2ePeer(name)

// A big text answer goes smaller; Cloudflare cannot do it on what is encrypted.
export const packs = (type: string) => /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg)/.test(type)
export const gzip = () => zlib.createGzip({ level: 5, flush: zlib.constants.Z_SYNC_FLUSH })

// ---- pairing: the side you trust ------------------------------------------------------

function closeHost() { clearTimeout(hostTimer); host?.pairing?.answer(false); host = null }
export function hostOpen(on: boolean) {
  if (saved.level === 'off' && on) throw new Error('Turn encryption on first')
  closeHost()
  if (on) {
    host = { until: Date.now() + PAIR_MS, tries: 0 }
    hostTimer = setTimeout(() => { closeHost(); told() }, PAIR_MS)
    hostTimer.unref()
  }
  told()
}
// An id counts only when the hub says it too: then nobody gets the sharing settings of another machine.
const checked = (p: PeerInfo, from?: Caller): PeerInfo => { const { id, ...rest } = p; return id && from?.kind === 'machine' && from.id === id ? { ...rest, id } : rest }

async function hostPairing(pipe: Pipe, first: string, from?: Caller) {
  const h = host
  if (!h || h.pairing || h.busy || h.tries >= TRIES || Date.now() > h.until) { pipe.send('no closed'); pipe.close(); return }
  h.busy = true
  let p: Pairing
  try { p = await pairHost(pipe, first, { me: await me(), info: { kind: 'machine', name: ctx.name(), id: await ctx.id() }, machines: machinesKnown }) }
  catch { h.busy = false; return }
  h.busy = false
  if (host !== h) return p.answer(false)
  // Only a try that shows a code counts: each one is one chance for somebody in between.
  h.tries++
  h.pairing = p; h.code = p.code; h.guest = checked(p.peer, from); h.answered = false; h.problem = undefined
  told()
  const r = await p.done
  if (host !== h) return
  if (r.ok) { closeHost(); add({ ...checked(p.peer, from), pub: p.pub, added: Date.now() }) }
  else {
    h.pairing = undefined; h.code = undefined; h.guest = undefined; h.answered = false
    h.problem = h.tries >= TRIES ? 'The pairing did not complete three times. Start it again.' : 'The pairing did not complete. You can try again.'
  }
  told()
}
export function hostAnswer(ok: boolean, code: unknown) {
  // The code goes with the answer: a click never approves a request that came after the page drew.
  if (!host?.pairing || host.code !== code) throw new Error('This pairing is over')
  host.answered = true
  host.pairing.answer(ok)
  told()
}

function add(d: Device) {
  if (saved.removed.some((r) => r.pub === d.pub)) saved.removed = saved.removed.filter((r) => r.pub !== d.pub)
  // A machine has one key: a new pairing takes the place of its old one.
  saved.devices = [...saved.devices.filter((x) => x.pub !== d.pub && !(d.kind === 'machine' && x.kind === 'machine' && (x.name === d.name || (d.id && x.id === d.id)))), d]
  if (d.kind === 'machine') { links.delete(d.name); outgoing.delete(d.name); plainOk.delete(d.name) }
  save(); told()
  void syncAll()
}

export function removeDevice(pub: string) {
  const d = device(pub)
  if (!d) throw new Error('No such browser or machine')
  gone(pub)
  save(); told()
  void syncAll()
}
function gone(pub: string, at = Date.now()) {
  const d = device(pub)
  saved.devices = saved.devices.filter((x) => x.pub !== pub)
  if (!saved.removed.some((r) => r.pub === pub)) saved.removed = [...saved.removed, { pub, at }].slice(-500)
  for (const g of [{ pub }, ...saved.grants.filter((x) => x.by === pub)]) for (const t of open.get(g.pub) ?? []) t.close()
  saved.grants = saved.grants.filter((g) => g.by !== pub)
  if (d?.kind === 'machine') { void outgoing.get(d.name)?.then((t) => t.close()).catch(() => {}); outgoing.delete(d.name); links.delete(d.name) }
}

// ---- pairing: this machine asks another one -----------------------------------------------

export function guestCancel() { if (guest) { guest.stop = true; guest.pairing?.answer(false) } guest = null; told() }
export function guestStart(machine: string) {
  if (saved.level === 'off') throw new Error('Turn encryption on first')
  if (!/^[a-z0-9-]{1,40}$/.test(machine)) throw new Error('No such machine')
  guestCancel()
  const g: NonNullable<typeof guest> = guest = { machine }
  told()
  void (async () => {
    const until = Date.now() + PAIR_MS
    // The other machine takes a pairing only after your click there: ask until then.
    while (!g.stop && Date.now() < until) {
      try {
        const p = await pairGuest(await ctx.dial(machine), { me: await me(), info: { kind: 'machine', name: ctx.name(), id: await ctx.id() } })
        if (g.stop) return p.answer(false)
        g.pairing = p; g.code = p.code; g.problem = undefined
        told()
        const r = await p.done
        if (g.stop) return
        g.pairing = undefined
        if (!r.ok) { g.code = undefined; g.answered = false; g.problem = 'The pairing did not complete.'; return told() }
        g.done = true
        add({ ...p.peer, kind: 'machine', name: machine, pub: p.pub, added: Date.now() })
        learn(r.machines, machine)
        return told()
      } catch (e) {
        g.problem = e instanceof TunnelError && e.why === 'closed' ? undefined : (e as Error).message
        told()
        await new Promise((r) => setTimeout(r, 2000))
      }
    }
    if (!g.stop) { g.problem = 'No pairing in 5 minutes. Start it again.'; told() }
  })()
}
export function guestAnswer(ok: boolean, code: unknown) {
  if (!guest?.pairing || guest.code !== code) throw new Error('This pairing is over')
  guest.answered = true
  guest.pairing.answer(ok)
  told()
}

// ---- the list of trusted devices, the same on all your machines -----------------------------

const machinesKnown = (): Device[] => [...saved.devices.filter((d) => d.kind === 'machine'), { kind: 'machine', name: ctx.name(), pub: saved.key!.pub, added: Date.now() }]
export const e2ePeers = machinesKnown

type List = { self?: unknown; devices?: unknown; removed?: unknown; subs?: unknown }
const mine = async () => ({ self: { kind: 'machine', name: ctx.name(), id: await ctx.id() } satisfies PeerInfo, devices: saved.devices, removed: saved.removed, subs: saved.subs })

// Devices another machine knows, when this one has no entry for them. A name or a key that is here
// already does not change: only a new pairing does that.
function learn(list: unknown, via: string): boolean {
  let n = false
  for (const x of (Array.isArray(list) ? list : []).slice(0, 500) as Device[]) {
    if (!isPub(x?.pub) || x.pub === saved.key?.pub || device(x.pub)) continue
    // Removed stays removed, except when you paired it again later.
    if (saved.removed.some((r) => r.pub === x.pub && !(Number(x.added) > r.at))) continue
    saved.removed = saved.removed.filter((r) => r.pub !== x.pub)
    const d = cleanInfo(x)
    if (d.kind === 'machine' && (d.name === ctx.name() || machineNamed(d.name))) continue
    if (d.id && saved.devices.some((y) => y.id === d.id)) delete d.id
    saved.devices.push({ ...d, pub: x.pub, added: Number(x.added) || Date.now(), via })
    n = true
  }
  return n
}
// What a paired machine sent, inside its encrypted connection. Its own list counts only when this
// machine shares everything with it.
function merge(pub: string, l: List, from?: Caller): void {
  const d = device(pub)
  if (!d) return
  const self = checked(cleanInfo(l.self), from)
  let n = false
  if (self.name !== d.name && !machineNamed(self.name)) { d.name = self.name; n = true }
  if (self.id && self.id !== d.id && !saved.devices.some((x) => x.id === self.id)) { d.id = self.id; n = true }
  if (ctx.full(d)) {
    for (const r of (Array.isArray(l.removed) ? l.removed : []).slice(0, 500) as { pub: string; at: number }[]) {
      if (!isPub(r?.pub) || r.pub === pub || r.pub === saved.key?.pub || saved.removed.some((x) => x.pub === r.pub)) continue
      // Paired here again after it was removed there: it stays.
      const known = device(r.pub)
      if (known && !known.via && known.added > Number(r.at)) continue
      gone(r.pub, Number(r.at) || Date.now()); n = true
    }
    if (learn(l.devices, d.name)) n = true
    for (const x of (Array.isArray(l.subs) ? l.subs : []).slice(0, 50)) if (keepSub(x)) n = true
  }
  if (n) { save(); told() }
}
export async function e2eSync(from: Caller, body: List) {
  const d = saved.devices.find((x) => x.kind === 'machine' && from.kind === 'machine' && x.name === from.name)
  if (!d) throw new Error('Not a paired machine')
  merge(d.pub, body, from)
  return await mine()
}
let syncing = false
async function syncAll() {
  if (syncing || saved.level === 'off' || !saved.devices.some((d) => d.kind === 'machine')) return
  syncing = true
  try {
    for (const name of await ctx.online()) {
      const d = machineNamed(name)
      if (!d) continue
      try {
        const t = await e2ePeer(name)
        if (!t) continue
        const r = await t.fetch('/api/remote/e2e/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await mine()) })
        if (r.ok) merge(d.pub, await r.json() as List)
        else await r.body?.cancel()
      } catch { /* the next time */ }
    }
  } finally { syncing = false }
}

// ---- going out ----------------------------------------------------------------------------

const outgoing = new Map<string, Promise<Tunnel>>()
export function goPlain(machine: string, on: boolean) {
  if (on && saved.level === 'required') throw new Error('This machine requires encryption for everything')
  if (on) plainOk.add(machine); else plainOk.delete(machine)
  links.delete(machine)
  told()
}
const link = (name: string, l: LinkState) => { const o = links.get(name); if (o?.lock !== l.lock || o.problem !== l.problem) { links.set(name, l); told() } }

// The encrypted connection to another machine. Null: go without it, as the setting allows. An error:
// nothing may go.
export async function e2ePeer(name: string): Promise<Tunnel | null> {
  if (saved.level === 'off') return null
  const d = machineNamed(name)
  if (!d) {
    if (saved.level === 'required') throw new TunnelError('failed', `${ctx.name()} requires encryption for everything, and ${name} is not paired. Pair it in Settings → Remote access.`)
    link(name, { lock: 'open' })
    return null
  }
  if (plainOk.has(name)) return null
  const have = outgoing.get(name)
  if (have) { try { const t = await have; if (!t.closed) return t } catch { /* a new one */ } }
  // Another call can have made the new one while this one waited.
  const now = outgoing.get(name)
  if (now && now !== have) return await now
  const p = (async () => {
    const t = await Tunnel.open(await ctx.dial(name), { me: await me(), remote: fromB64(d.pub) as Bytes })
    setTimeout(() => t.close(), DAY).unref()
    return t
  })()
  outgoing.set(name, p)
  try {
    const t = await p
    link(name, { lock: 'locked' })
    return t
  } catch (e) {
    outgoing.delete(name)
    const why = e instanceof TunnelError ? e.why : 'failed'
    // It said so inside the encrypted connection, so nobody in between did.
    if (why === 'off' && saved.level !== 'required') { link(name, { lock: 'open' }); return null }
    if (why !== 'offline') link(name, { lock: 'failed', problem: (e as Error).message })
    throw e
  }
}
