// What the two service workers share: the types of a worker that they use (the page's TypeScript setup
// has the DOM's types only), and one request of the browser through an encrypted connection.

import { fetchAgain, type Tunnel } from '../../../shared/tunnel.ts'

type Wait = { waitUntil(p: Promise<unknown> | void): void }
type Client = { id: string; url: string; postMessage(m: unknown, t?: Transferable[]): void; focus?(): Promise<unknown> }
export type Fetched = Wait & { request: Request; clientId: string; resultingClientId: string; respondWith(r: Promise<Response>): void }
export type Sw = {
  addEventListener(t: 'install' | 'activate', f: (e: Wait) => void): void
  addEventListener(t: 'message', f: (e: Wait & { data: { type?: string } | null }) => void): void
  addEventListener(t: 'fetch', f: (e: Fetched) => void): void
  addEventListener(t: 'push', f: (e: Wait & { data: { json(): unknown } | null }) => void): void
  addEventListener(t: 'notificationclick', f: (e: Wait & { notification: Notification }) => void): void
  skipWaiting(): Promise<void>
  registration: ServiceWorkerRegistration
  clients: { claim(): Promise<void>; get(id: string): Promise<Client | undefined>; matchAll(o: object): Promise<Client[]>; openWindow(u: string): Promise<unknown> }
}

// open: gives the connection, a new one when the last one closed.
export async function throughTunnel(open: () => Promise<Tunnel>, r: Request, path: string): Promise<Response> {
  const body = r.method === 'GET' || r.method === 'HEAD' ? null : await r.arrayBuffer()
  return (await fetchAgain(open, path, { method: r.method, headers: Object.fromEntries(r.headers), body, signal: r.signal }))!
}
