// What one of a session's subagents (an Agent tool call) did: its text and its tool calls, read from
// its Claude Code transcript, <project>/<csid>/subagents/agent-<id>.jsonl, or from Codinger's copy
// of it (server/archive.ts) after Claude Code deleted it. The page shows it under the Agent call
// (Transcript.tsx, AgentTool) and asks again while the agent runs.

import fs from 'node:fs'
import path from 'node:path'
import { PROJECTS } from './meter.ts'
import { ARCHIVE } from './archive.ts'
import type { AgentActivity, AgentStep } from '../shared/types.ts'

const MAX_INPUT = 4000
const MAX_RESULT = 6000

const cut = (s: string, n: number) => s.length > n ? s.slice(0, n) + '\n… (truncated)' : s
// Long strings in a tool's input (a file that Write writes) keep their start only.
function slim(v: unknown): unknown {
  if (typeof v === 'string') return cut(v, MAX_INPUT)
  if (Array.isArray(v)) return v.map(slim)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, slim(x)]))
  return v
}
const textOf = (c: unknown): string => typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((x: any) => x?.type === 'text' ? x.text : `[${x?.type}]`).join('\n') : ''

// The subagent's folders: <root>/<project>/<csid>/subagents, for each Claude Code session of the Codinger session.
function folders(csids: string[]): string[] {
  const out: string[] = []
  for (const root of [PROJECTS, ARCHIVE]) {
    let dirs: string[] = []
    try { dirs = fs.readdirSync(root) } catch { continue }
    for (const d of dirs) for (const c of csids) {
      const f = path.join(root, d, c, 'subagents')
      if (fs.existsSync(f)) out.push(f)
    }
  }
  return out
}

// The agent's transcript: by its id (in the Agent call's result), else by the call's id
// (in agent-<id>.meta.json, which only Claude Code's own folder has: for a call still running).
const found = new Map<string, string>()
function fileOf(csids: string[], agentId: string | null, toolUseId: string): string | null {
  const known = found.get(toolUseId)
  if (known && fs.existsSync(known)) return known
  for (const dir of folders(csids)) {
    let f: string | null = null
    if (agentId && fs.existsSync(path.join(dir, `agent-${agentId}.jsonl`))) f = path.join(dir, `agent-${agentId}.jsonl`)
    else if (dir.startsWith(PROJECTS)) {
      for (const m of fs.readdirSync(dir).filter((x) => x.endsWith('.meta.json'))) {
        try {
          if (JSON.parse(fs.readFileSync(path.join(dir, m), 'utf8')).toolUseId === toolUseId) { f = path.join(dir, m.replace(/\.meta\.json$/, '.jsonl')); break }
        } catch {}
      }
    }
    if (f && fs.existsSync(f)) { found.set(toolUseId, f); return f }
  }
  return null
}

const cache = new Map<string, { size: number; a: AgentActivity }>()

export function agentActivity(csids: string[], agentId: string | null, toolUseId: string): AgentActivity | null {
  const f = fileOf(csids, agentId, toolUseId)
  if (!f) return null
  let size = 0
  try { size = fs.statSync(f).size } catch { return null }
  const c = cache.get(f)
  if (c?.size === size) return c.a
  const steps: AgentStep[] = []
  const tools = new Map<string, Extract<AgentStep, { type: 'tool' }>>()
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line) continue
    let x: any
    try { x = JSON.parse(line) } catch { continue }
    const content = x.message?.content
    if (x.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === 'text' && b.text?.trim()) steps.push({ type: 'text', text: b.text })
        // A background agent can give its answer with this tool, not as text.
        else if (b.type === 'tool_use' && b.name === 'SubagentHandback' && typeof b.input?.message === 'string') steps.push({ type: 'text', text: b.input.message })
        else if (b.type === 'tool_use') {
          const t: Extract<AgentStep, { type: 'tool' }> = { type: 'tool', id: b.id, name: b.name, input: slim(b.input) }
          tools.set(b.id, t)
          steps.push(t)
        }
      }
    } else if (x.type === 'user' && Array.isArray(content)) {
      for (const b of content) {
        const t = b.type === 'tool_result' ? tools.get(b.tool_use_id) : undefined
        if (t) { t.result = cut(textOf(b.content), MAX_RESULT); if (b.is_error) t.isError = true }
      }
    }
  }
  let finished: boolean | null = null
  try { finished = !!JSON.parse(fs.readFileSync(f.replace(/\.jsonl$/, '.meta.json'), 'utf8')).finished } catch {}
  const a: AgentActivity = { steps, finished }
  cache.set(f, { size, a })
  return a
}
