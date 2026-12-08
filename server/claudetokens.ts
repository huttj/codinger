// The tokens of Claude sessions (SessionMeta.tokens), as other agents' sessions have them.
//
// A session's tokens are all the tokens of its calls: new input, cache reads, cache writes
// and output (subagents' calls, notes and keep-warm calls included, as in its spend). Cache
// reads are most of them: each call reads the whole context again. This is the count that
// shows when you choose to see costs in tokens (web/src/cache.ts), the same as for other agents.
//
// Codinger counts them from December 8, 2026 (server/session.ts, server/notes.ts). For the
// sessions from before, one pass takes them from the usage ledger (server/usage.ts), which
// counted every call of each Claude Code session from its transcript.

import fs from 'node:fs'
import path from 'node:path'
import { DATA, readEvents } from './store.ts'
import { claudeIdsOf, firstPass, tokOf } from './usage.ts'
import { NO_TOKENS, addTokens } from './agentusage.ts'
import type { AgentTokens, SessionMeta } from '../shared/types.ts'

const DONE = path.join(DATA, 'claude-tokens.json')

// The tokens of one call's usage.
export const usageTokens = (u: any): AgentTokens =>
  ({ calls: 1, input: u.input_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, reasoning: 0 })

// Add a call's tokens. was: what an earlier line of the same message counted (its blocks come
// as separate lines with the usage so far): only what grew counts.
export function countTokens(m: SessionMeta, now: AgentTokens, was?: AgentTokens) {
  const d = was ? { calls: 0, input: Math.max(0, now.input - was.input), read: Math.max(0, now.read - was.read), write: Math.max(0, now.write - was.write), output: Math.max(0, now.output - was.output), reasoning: 0 } : now
  const t = m.tokens ?? { ...NO_TOKENS, since: Date.now() }
  m.tokens = { ...t, ...addTokens(t, d) }
}

// Once: the tokens of the Claude sessions so far, from the ledger. They take the place of what
// this run counted before the ledger's first pass ended, which the pass counted too.
export async function backfillClaudeTokens(metas: () => SessionMeta[], changed: () => void) {
  if (fs.existsSync(DONE)) return
  await firstPass
  const set: Record<string, number> = {}
  for (const m of metas()) {
    if (m.provider) continue
    const ids = new Set([m.claudeSessionId, ...claudeIdsOf(m.id), ...readEvents(m.id).map((e) => (e as { csid?: string }).csid)].filter((x): x is string => !!x))
    const x = tokOf([...ids])
    if (!x) continue
    const k = x.tok
    m.tokens = { calls: k.calls, input: k.input, read: k.read, write: k.w5 + k.w1h, output: k.out, reasoning: 0, since: x.first }
    set[m.id] = k.input + k.read + k.w5 + k.w1h + k.out
  }
  fs.writeFileSync(DONE, JSON.stringify({ at: Date.now(), set }, null, 1))
  changed()
}
