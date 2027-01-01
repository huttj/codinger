// Your own system prompt (server/baseprompt.ts). Run: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codinger-prompt-')))
process.env.CODINGER_HOME = path.join(home, 'data')
process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude')
const { BASE_PROMPT_FILE, basePrompt, fillPrompt, memoryDir } = await import('../server/baseprompt.ts')
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
const slug = (p: string) => path.join(home, 'claude', 'projects', p.replace(/[^a-zA-Z0-9]/g, '-'), 'memory')

test('a model part stays only for its model', () => {
  const t = 'A\n\n{{#model claude-opus-5-6}}\nOnly Opus\n{{/model}}\nB'
  assert.equal(fillPrompt(t, { cwd: home, model: 'claude-opus-5-6[1m]' }), 'A\n\nOnly Opus\nB')
  for (const model of ['claude-haiku-5-5', null]) assert.equal(fillPrompt(t, { cwd: home, model }), 'A\n\nB')
})
test('the memory folder is one for a repository, its subfolders and its worktrees', () => {
  const plain = path.join(home, 'plain dir'), repo = path.join(home, 'repo'), sub = path.join(repo, 'sub'), wt = path.join(home, 'wt')
  fs.mkdirSync(plain); fs.mkdirSync(sub, { recursive: true })
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: repo, stdio: 'ignore' })
  git('init'); git('commit', '--allow-empty', '-m', 'x'); git('worktree', 'add', wt)
  assert.equal(memoryDir(plain), slug(plain))
  for (const d of [repo, sub, wt]) assert.equal(memoryDir(d), slug(repo))
  assert.equal(fillPrompt('{{memory_dir}}', { cwd: sub, model: null }), slug(repo))
})
test('no file, or an empty one, keeps the default prompt', () => {
  const o = { cwd: home, model: null }
  assert.equal(basePrompt(o), null)
  fs.writeFileSync(BASE_PROMPT_FILE, ' \n'); assert.equal(basePrompt(o), null)
  fs.writeFileSync(BASE_PROMPT_FILE, 'Mine\n'); assert.equal(basePrompt(o), 'Mine')
})
