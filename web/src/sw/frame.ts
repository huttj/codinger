// The first page of an artifact's frame when the machine's connection is encrypted, at
// artifacts.<hub>/m/<machine>/_codinger/start#<the artifact> (remote/src/index.ts).
// The artifact is after the #, as a browser does not send that part to the hub.
//
// The frame must not get the browser's key: an artifact's script could then use the whole machine. So
// it makes a key of its own here, and the Codinger page around it asks the machine to let that key
// read artifacts (web/src/e2e.ts). Then the worker of this host (frameworker.ts) gets the artifact.

import { appOfHost } from '../../../shared/apps.ts'
import { toB64 } from '../../../shared/tunnel.ts'
import { keep, kept, makeKey, openKey, type FrameKey } from '../e2ekeep.ts'

// A local app has a host of its own (shared/apps.ts); an artifact is under its machine's path.
const appId = appOfHost(location.host), machine = appId ?? /^\/m\/([a-z0-9-]{1,40})\//.exec(location.pathname)![1], base = appId ? '' : `/m/${machine}`
const app = location.origin.replace(/\/\/(artifacts|app-[a-z0-9]+)\./, '//web.')
const say = (t: string) => { document.body.textContent = t }

async function key() {
  const have = await kept<FrameKey>(machine)
  if (have?.remote && have.until > Date.now() + 60_000 && await openKey(have)) return
  if (parent === window) throw new Error('Open it from Codinger.')
  const k = await makeKey(machine)
  const got = await new Promise<{ remote?: string; until?: number; error?: string }>((ok) => {
    addEventListener('message', (e) => { if (e.origin === app && e.source === parent && e.data?.codinger === 'e2e-key') ok(e.data) })
    setTimeout(() => ok({ error: 'Codinger did not answer.' }), 15_000)
    parent.postMessage({ codinger: 'e2e-key', ...(appId ? { app: appId } : { machine }), pub: toB64(k.pub) }, app)
  })
  if (!got.remote || !got.until) throw new Error(got.error ?? 'No key')
  await keep(machine, { ...k, remote: got.remote, until: got.until } satisfies FrameKey)
}

void (async () => {
  try {
    await key()
    const reg = await navigator.serviceWorker.register('sw.js', { scope: `${base}/` })
    if (!navigator.serviceWorker.controller) await new Promise<void>((ok) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => ok())
      void navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller ? ok() : reg.active?.postMessage({ type: 'claim' }))
    })
    const to = location.hash.slice(1)
    // Only a page of this machine's artifacts, or of this app.
    if (!(appId ? /^\/(?![/\\])/ : /^\/[^/\\_]/).test(to)) throw new Error('No such page')
    location.replace(base + to)
  } catch (e) { say(`This page cannot show: ${(e as Error).message}`) }
})()
