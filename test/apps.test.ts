// Local apps (server/apps.ts, shared/apps.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { answerApp, archiveApp, appRequest, appTool, dropAsks, framedBy, openApps, programFits, startApps } from '../server/apps.ts'
import type { SessionMeta } from '../shared/types.ts'
import { appOfHost, canReopen, sameApp, type LocalApp } from '../shared/apps.ts'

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

test('an app is its folder and start command: a new run on another port takes the place of the old one', async () => {
  const servers = await Promise.all([0, 1, 2].map(async () => { const s = http.createServer((_q, r) => r.end('ok')); await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok)); return s }))
  const [p1, p2, p3] = servers.map((s) => (s.address() as { port: number }).port)
  const m = { id: 's', cwd: '/', title: 's' } as unknown as SessionMeta, m2 = { id: 't', cwd: '/', title: 't' } as unknown as SessionMeta
  startApps({ metas: () => [m, m2], meta: (id) => id === 's' ? m : m2, ownPorts: () => [], frames: () => [], changed() {}, push: async () => null, note() {}, show() {} })
  const ask = async (s: SessionMeta, o: object) => { await appTool(s.id).run({ name: 'x', reason: 'x', ...o } as never); const a = s.apps!.at(-1)!; answerApp(s, a.id, true, {}); return a }
  try {
    await assert.rejects(async () => appTool('s').run({ name: 'x', reason: 'x', port: p1 } as never), /Give start/)
    const a = await ask(m, { port: p1, start: { command: 'run a' }, encrypted_only: true })
    const other = await ask(m, { port: p2, start: { command: 'run b' } })
    const again = await ask(m2, { port: p3, start: { command: 'run a' } })
    assert.deepEqual([a.state, other.state, again.state], ['closed', 'open', 'open'])
    assert.equal(again.encryptedOnly, true)
    // Another app on the port of an open one: both keep an entry.
    const c = await ask(m, { port: p2, start: { command: 'run c' } })
    assert.deepEqual([other.state, canReopen(m.apps, other), c.state], ['closed', true, 'open'])
    // Another start command for the same app: the old entry goes.
    const d = await ask(m, { port: p2, start: { command: 'run c --fast' }, replaces: c.id })
    assert.deepEqual([c.state, canReopen(m.apps, c), d.state], ['closed', false, 'open'])
  } finally { for (const s of servers) { s.closeAllConnections(); s.close() } }
})

test('an archived app is closed, and can open again', () => {
  const a: LocalApp = { id: 'aaaaaaaaaaaa', ts: 1, port: 1, name: 'x', reason: '', state: 'open' }
  const m = { id: 's', apps: [a, { ...a, id: 'bbbbbbbbbbbb', port: 2, state: 'asked' }] } as unknown as SessionMeta
  startApps({ metas: () => [m], meta: () => m, ownPorts: () => [], frames: () => [], changed() {}, push: async () => null, note() {}, show() {} })
  archiveApp(m, a.id, true)
  assert.deepEqual([a.state, !!a.archived, openApps(), canReopen(m.apps, a)], ['closed', true, [], true])
  archiveApp(m, a.id, false)
  assert.deepEqual([a.state, a.archived], ['closed', undefined])
  assert.throws(() => archiveApp(m, 'bbbbbbbbbbbb', true))
})

test('an app with no start command is the same app as one with its port and name', () => {
  const old: LocalApp = { id: 'aaaaaaaaaaaa', ts: 1, port: 4620, name: 'Orders', reason: '', state: 'closed' }
  const now: LocalApp = { ...old, id: 'bbbbbbbbbbbb', state: 'open', start: { command: 'npm start', cwd: '/a' } }
  assert.equal(sameApp(old, now, false), true)
  assert.equal(sameApp(old, { ...now, name: 'Another' }, false), false)
  assert.equal(sameApp({ ...now, start: { command: 'npm start', cwd: '/b' } }, now, false), false)
})
