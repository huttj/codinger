// Your own system prompt, in place of Claude Code's default one (Settings → New sessions; on by default, once the file is there).
// It goes to claude with --system-prompt-file, and Codinger's own section still goes after it with
// --append-system-prompt-file. Claude Code keeps its first line, its tool descriptions and the memory
// index. It leaves out its instructions for writing memory, so the file can give them with {{memory_dir}}.
//
// In the file:
//   {{memory_dir}}                        the memory folder of the session's project
//   {{#model claude-opus-5-6}}…{{/model}}  only for a model whose id starts with that text

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA } from './store.ts'

export const BASE_PROMPT_FILE = path.join(DATA, 'system-prompt.md')

// Claude Code's memory folder for a directory: one for a repository, with its worktrees and subfolders.
export function memoryDir(cwd: string): string {
  let root = cwd
  try { root = fs.realpathSync(cwd) } catch { /* not there: the path as given */ }
  root = repoRoot(root) ?? root
  const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
  return path.join(config, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), 'memory')
}

function repoRoot(from: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const git = path.join(dir, '.git')
    try {
      if (fs.statSync(git).isDirectory()) return dir
      // A worktree: .git is a file that names its git folder, and commondir there leads to the main one.
      const own = path.resolve(dir, /^gitdir: (.+)$/m.exec(fs.readFileSync(git, 'utf8'))?.[1].trim() ?? '')
      try { return path.dirname(path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim())) } catch { return dir }
    } catch { /* no .git here */ }
    if (dir === path.dirname(dir)) return null
  }
}

export function fillPrompt(text: string, o: { cwd: string; model: string | null }): string {
  return text
    .replace(/\{\{#model ([^}\s]+)\}\}\r?\n?([\s\S]*?)\{\{\/model\}\}\r?\n?/g, (_, id: string, body: string) => o.model?.startsWith(id) ? body : '')
    .replaceAll('{{memory_dir}}', () => memoryDir(o.cwd))
    .trim()
}

// The prompt for a new conversation; null: no file, or nothing in it, so Claude Code's default stays.
export function basePrompt(o: { cwd: string; model: string | null }): string | null {
  let text: string
  try { text = fs.readFileSync(BASE_PROMPT_FILE, 'utf8') } catch { return null }
  return fillPrompt(text, o) || null
}
