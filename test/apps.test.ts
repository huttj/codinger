// Local apps (server/apps.ts, shared/apps.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { appRequest, dropAsks, framedBy, openApps, programFits, startApps } from '../server/apps.ts'
import type { SessionMeta } from '../shared/types.ts'
import { appOfHost, type LocalApp } from '../shared/apps.ts'

test('only Codinger\'s page may frame an app, and its other rules stay', () => {
  const us = ['https://web.x.app'], rule = 'frame-ancestors https://web.x.app'
  assert.equal(framedBy(undefined, us), rule)
  assert.equal(framedBy("default-src 'self'; frame-ancestors 'none'", us), `default-src 'self', ${rule}`)
  assert.equal(framedBy("Frame-Ancestors *; img-src data:, script-src 'none'; frame-ancestors a.b", us), `img-src data:, script-src 'none', ${rule}`)
  assert.equal(framedBy("frame-ancestors 'none'", us), rule)
})
test('an app\'s id comes only from its own kind of host', () => {
  assert.equal(appOfHost('app-abcdefgh2345.codinger.app'), 'abcdefgh2345')
  for (const h of ['web.codinger.app', 'app-short.codinger.app', 'x.app-abcdefgh2345.codinger.app', 'app-ABCDEFGH2345.codinger.app']) assert.equal(appOfHost(h), undefined)
})
test('only the program you saw, or the one that the start command put there, may use the port', () => {
  const a: LocalApp = { id: 'abcdefgh2345', ts: 0, port: 4620, name: 'x', reason: 'x', state: 'open', program: 'node a.mjs' }
  assert.equal(programFits(a, 'node a.mjs', false), true)
  assert.equal(programFits(a, 'node b.mjs', true), false)          // no start waits for its program
  a.adopt = true
  assert.equal(programFits(a, 'node b.mjs', false), false)         // the start ended
  assert.equal(programFits(a, '', true), true)
  assert.equal(a.adopt, true)                                      // the machine did not say it: still open
  assert.equal(programFits(a, '/bin/node a.mjs', true), true)
  assert.equal(programFits(a, 'node b.mjs', true), false)          // only the first one
  assert.equal(programFits(a, '/bin/node a.mjs', false), true)
  assert.equal(programFits(a, 'node a.mjs', false), true)
})

test('an archive keeps the open apps, and drops what waits for an answer', async () => {
  const app = http.createServer((_q, r) => r.end('the app'))
  await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok))
  const port = (app.address() as { port: number }).port
  const one = (id: string, state: LocalApp['state']): LocalApp => ({ id, ts: 0, port, name: id, reason: '', state })
  const m = { id: 's', archived: true, apps: [one('aaaaaaaaaaaa', 'open'), one('bbbbbbbbbbbb', 'asked'), one('cccccccccccc', 'closed')] } as unknown as SessionMeta
  startApps({ metas: () => [m], meta: () => m, ownPorts: () => [], frames: () => [], changed() {}, push: async () => null, note() {}, show() {} })
  dropAsks(m)
  assert.deepEqual(m.apps!.map((a) => a.state), ['open', 'no', 'closed'])
  assert.deepEqual(openApps(), ['aaaaaaaaaaaa'])
  const door = http.createServer((q, r) => { appRequest(q.url!.slice(1), '/', q, r).catch((e) => r.writeHead(e.status ?? 500).end()) })
  await new Promise<void>((ok) => door.listen(0, '127.0.0.1', ok))
  const at = `http://127.0.0.1:${(door.address() as { port: number }).port}/`
  try {
    const open = await fetch(`${at}aaaaaaaaaaaa`)
    assert.equal(open.status, 200)
    assert.equal(await open.text(), 'the app')
    for (const id of ['bbbbbbbbbbbb', 'cccccccccccc']) assert.equal((await fetch(at + id)).status, 404)
  } finally { for (const x of [door, app]) { x.closeAllConnections(); x.close() } }
})
