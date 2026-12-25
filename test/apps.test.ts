// Local apps (server/apps.ts, shared/apps.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { framedBy } from '../server/apps.ts'
import { appOfHost } from '../shared/apps.ts'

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
