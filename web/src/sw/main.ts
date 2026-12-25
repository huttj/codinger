// Codinger's service worker, at /sw.js (vite.config.ts). It has two jobs:
//
// - It shows the push notifications that the hub sends, and a click on one opens its session (push.ts).
// - On the hub's page, it gets what the browser loads itself from a paired machine (images, video,
//   PDFs, frames, a file in a new tab) through an encrypted connection (docs/hub-encryption-design.md).
//   The page sends its own requests through the page's connection (e2e.ts).

import { fromB64, Tunnel, TunnelError, TUNNEL_PATH } from '../../../shared/tunnel.ts'
import { dialTo, kept, openKey, type KeptKey, type Pin } from '../e2ekeep.ts'
import { throughTunnel, type Sw } from './through.ts'

const sw = self as unknown as Sw

sw.addEventListener('install', () => void sw.skipWaiting())
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()))
sw.addEventListener('message', (e) => { if (e.data?.type === 'claim') e.waitUntil(sw.clients.claim()) })

// ---- encrypted connections ------------------------------------------------------------------

const TO = /^\/m\/([a-z0-9-]{1,40})(\/.*)$/
// The page's own files hold nothing of yours, and the machine sends them in plain form too (server/remote.ts).
const PAGE_FILE = /^\/(assets\/[\w.-]+|[\w-]+\.(png|js|html|webmanifest))?$/

const tunnels = new Map<string, Promise<Tunnel>>()
async function tunnelTo(machine: string, pin: Pin): Promise<Tunnel> {
  const have = await tunnels.get(machine)?.catch(() => null)
  if (have && !have.closed) return have
  const p = (async () => {
    const key = await openKey(await kept<KeptKey>('key'))
    if (!key) throw new TunnelError('unknown', 'This browser lost its key')
    return await Tunnel.open(await dialTo(`/m/${machine}${TUNNEL_PATH}`, machine), { me: key, remote: fromB64(pin.pub) })
  })()
  tunnels.set(machine, p)
  p.catch(() => { if (tunnels.get(machine) === p) tunnels.delete(machine) })
  return await p
}

// A page that you told to go on without encryption says so; nobody else can.
async function plainAllowed(id: string, machine: string): Promise<boolean> {
  const c = id ? await sw.clients.get(id) : undefined
  if (!c) return false
  return await new Promise((ok) => {
    const ch = new MessageChannel()
    ch.port1.onmessage = (e) => ok(e.data === true)
    setTimeout(() => ok(false), 1000)
    c.postMessage({ type: 'codinger-plain', machine }, [ch.port2])
  })
}

// Kept by content, so it never changes: the browser's own cache does not see what comes from here.
const CACHE = 'codinger-media', MOST = 400
const KEPT = /^\/api\/(images|media)\//
async function cachePut(req: Request, res: Response) {
  const c = await caches.open(CACHE)
  await c.put(req, res)
  const keys = await c.keys()
  for (const k of keys.slice(0, Math.max(0, keys.length - MOST))) await c.delete(k)
}

// An agent's page or SVG never runs as this site, whatever the machine's answer says.
function sandboxed(r: Response): Response {
  const type = r.headers.get('content-type') ?? '', csp = r.headers.get('content-security-policy') ?? ''
  if (!/html|xml|svg/i.test(type) || /(^|;)\s*sandbox(\s|;|$)/.test(csp) && !/allow-same-origin/.test(csp)) return r
  const headers = new Headers(r.headers)
  headers.set('content-security-policy', 'sandbox')
  return new Response(r.body, { status: r.status, headers })
}

async function answer(e: { request: Request; clientId: string; resultingClientId: string }, machine: string, path: string): Promise<Response> {
  const pin = (await kept<Pin[]>('machines') ?? []).find((p) => p.name === machine)
  if (!pin) return await fetch(e.request)
  const lasting = e.request.method === 'GET' && KEPT.test(path) && !e.request.headers.has('range')
  const have = lasting ? await caches.open(CACHE).then((c) => c.match(e.request)).catch(() => undefined) : undefined
  if (have) return have
  let t: Tunnel
  try { t = await tunnelTo(machine, pin) } catch (x) {
    // "off" came inside the encrypted connection, so the machine said it.
    if (x instanceof TunnelError && x.why === 'off' || await plainAllowed(e.clientId, machine)) return await fetch(e.request)
    return new Response(`No encrypted connection to ${machine}: ${(x as Error).message}`, { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  const r = sandboxed(await throughTunnel(async () => t.closed ? await tunnelTo(machine, pin) : t, e.request, path))
  if (lasting && r.status === 200) void cachePut(e.request, r.clone()).catch(() => {})
  return r
}

sw.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  const m = u.origin === location.origin && TO.exec(u.pathname)
  if (!m || PAGE_FILE.test(m[2])) return
  e.respondWith(answer(e, m[1], m[2] + u.search))
})

// ---- notifications ---------------------------------------------------------------------------

type Note = { title?: string; body?: string; icon?: string; machine?: string; session?: string }
sw.addEventListener('push', (e) => {
  let d: Note = {}
  try { d = e.data ? e.data.json() as Note : {} } catch { /* not JSON */ }
  // One notification for each session: a new one takes the place of the old.
  e.waitUntil(sw.registration.showNotification(d.title || 'Codinger', {
    body: d.body || '',
    // The session's critter; an iPhone shows the app's icon in its place.
    ...(d.icon ? { icon: d.icon } : {}),
    tag: `${d.machine}~${d.session}`,
    renotify: true,
    data: { machine: d.machine || '', session: d.session || '' },
  } as NotificationOptions))
})

sw.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const { machine, session } = (e.notification.data ?? {}) as Note
  e.waitUntil((async () => {
    const pages = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const page = pages.find((c) => new URL(c.url).origin === location.origin)
    if (page) {
      page.postMessage({ type: 'codinger-push', machine, session })
      return await page.focus?.()
    }
    return await sw.clients.openWindow(`/?push=${encodeURIComponent(`${machine}~${session}`)}`)
  })())
})
