// Reads of session files on disk (server/readguard.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import { deny, guardCommand, readRefusal } from '../server/readguard.ts'

const H = os.homedir(), D = `${H}/.codinger`, C = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const closed = [{ id: 'deadbee1', csids: [C], title: 'Other' }]
const bash = (command: string, cwd = '/w') => readRefusal({ tool_name: 'Bash', tool_input: { command }, cwd }, closed, D)
const read = (file_path: string) => readRefusal({ tool_name: 'Read', tool_input: { file_path }, cwd: '/w' }, closed, D)

test('a closed session is refused, however it is named', () => {
  assert.match(read(`${D}/events/deadbee1.jsonl`)!, /read_session with the id deadbee1/)
  assert.ok(read(`${H}/.claude/projects/-w/${C}.jsonl`))
  for (const c of ['cat ~/.codinger/events/deadbee1.jsonl', 'cat "$HOME/.codinger/events/deadbee1.jsonl" | tail', `jq . ~/.claude/projects/*/${C}.jsonl`, 'cp ~/.codinger/events/{deadbee1,x}.jsonl /tmp']) assert.ok(bash(c), c)
  assert.ok(bash('tail deadbee1.jsonl', `${D}/events`))
})
test('all transcripts at once, and the database, are refused', () => {
  for (const c of ['grep -r secret ~/.codinger/events', 'cat ~/.codinger/events/*.jsonl', 'rg foo ~/.claude/projects', 'sqlite3 ~/.codinger/sessions.db "select json from sessions"']) assert.ok(bash(c), c)
  assert.ok(readRefusal({ tool_name: 'Grep', tool_input: { pattern: 'x', path: `${D}/events` } }, closed, D))
})
test('all else goes: open sessions, memory, lists, ordinary work', () => {
  for (const f of [`${D}/events/12345678.jsonl`, `${H}/.claude/projects/-w/memory/MEMORY.md`, `${H}/.claude/projects/-w/cccccccc-1111-4222-8333-bbbbbbbbbbbb/tool-results/a.txt`, '/w/src/events/a.ts']) assert.equal(read(f), null, f)
  for (const c of ['ls ~/.codinger/events', 'grep -rn events src', 'cat ~/.claude/projects/-w/memory/a.md', 'cat ~/.codinger/events/12345678.jsonl', 'git log deadbee1']) assert.equal(bash(c), null, c)
  assert.equal(readRefusal({ tool_name: 'Bash', tool_input: { command: 'cat ~/.codinger/events/*' } }, [], D), null)
})
test('the hook refuses such a read when Codinger does not answer, and asks nothing for other calls', { skip: process.platform === 'win32' }, () => {
  const run = (command: string) => execFileSync('sh', ['-c', guardCommand('http://127.0.0.1:9/x')], { input: JSON.stringify({ tool_input: { command } }) }).toString()
  assert.equal(run('ls'), '')
  assert.deepEqual(JSON.parse(run('cat ~/.codinger/events/a.jsonl')), deny('Codinger did not answer, so this read of session files is refused. Try again.'))
})
