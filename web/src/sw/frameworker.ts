// The service worker of the artifacts host, for one machine (/m/<machine>/), or of a local app's own
// host (app-<id>.…): it gets the artifacts, or the app, through an encrypted connection, with the key that frame.ts made. That key can do nothing else.

import { appError, appOfHost } from '../../../shared/apps.ts'
import { fromB64, Tunnel, TunnelError, TUNNEL_PATH } from '../../../shared/tunnel.ts'
import { dialTo, keep, kept, openKey, type FrameKey } from '../e2ekeep.ts'
import { throughTunnel, type Sw } from './through.ts'

const sw = self as unknown as Sw
sw.addEventListener('install', () => void sw.skipWaiting())
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()))
sw.addEventListener('message', (e) => { if (e.data?.type === 'claim') e.waitUntil(sw.clients.claim()) })

const appId = appOfHost(location.host), machine = appId ?? /^\/m\/([a-z0-9-]{1,40})\//.exec(location.pathname)![1], base = appId ? '' : `/m/${machine}`
let open: Promise<Tunnel> | null = null
async function tunnel(): Promise<Tunnel> {
  const have = await open?.catch(() => null)
  if (have && !have.closed) return have
  const p = open = (async () => {
    const k = await kept<FrameKey>(machine), me = await openKey(k)
    if (!k || !me || k.until < Date.now()) throw new TunnelError('unknown', 'The key of this frame ended. Load it again.')
    return await Tunnel.open(await dialTo(base + TUNNEL_PATH, machine), { me, remote: fromB64(k.remote) })
  })()
  p.catch(() => { if (open === p) open = null })
  return await p
}

async function answer(r: Request, path: string): Promise<Response> {
  try { return await throughTunnel(tunnel, r, path) } catch (x) {
    const why = x instanceof TunnelError ? x.why : 'failed'
    // The machine said it, inside the encrypted connection.
    if (why === 'off') return await fetch(r)
    // A new key: the first page asks for one again.
    if (why === 'unknown' && r.mode === 'navigate') {
      await keep(machine, null)
      return Response.redirect(`${base}/_codinger/start#${path}`)
    }
    const e = appError(`no answer through the encrypted connection: ${(x as Error).message}`)
    return new Response(e.body, { status: 502, headers: e.headers })
  }
}

sw.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (u.origin !== location.origin || !u.pathname.startsWith(`${base}/`) || u.pathname.startsWith(`${base}/_codinger/`)) return
  e.respondWith(answer(e.request, u.pathname.slice(base.length) + u.search))
})
