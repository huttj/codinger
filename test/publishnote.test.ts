// The note a publish to Prolifica sends (shared/artifacts.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { publishNote, type ArtifactPublished } from '../shared/artifacts.ts'

const versions = [{ n: 1, at: 0, note: 'First page' }, { n: 2, at: 0, note: 'Adds A' }, { n: 3, at: 0 }, { n: 4, at: 0, note: 'Adds B' }, { n: 5, at: 0, note: 'Adds C' }]
const up = (local: number, note?: string) => ({ version: 3, local, history: [{ version: 3, local, at: 0, note }] }) as ArtifactPublished

test('a new version: what changed since the last publish', () => {
  assert.deepEqual(publishNote({ versions, published: up(2, 'Adds A') }, 5), { text: 'Adds B · Adds C', onto: false })
  assert.equal(publishNote({ versions, published: up(2) }, 4).text, 'Adds B')
  assert.equal(publishNote({ versions, published: up(5) }, 2).text, '')
})
test('a replace: the note of the replaced version first, when Codinger knows it', () => {
  assert.deepEqual(publishNote({ versions, published: up(4, 'My words') }, 5, true), { text: 'My words · Adds C', onto: false })
  assert.deepEqual(publishNote({ versions, published: up(4) }, 5, true), { text: 'Adds C', onto: true })
})
test('a first publish: a note only for a page made from another', () => {
  assert.equal(publishNote({ versions }, 2).text, '')
  assert.equal(publishNote({ versions, remix: true }, 2).text, 'First page · Adds A')
})
