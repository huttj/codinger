// A one-off call on the conversation of a session on another agent CLI, which leaves the
// conversation as it is: what Claude Code does with --fork-session --no-session-persistence
// (Session.forkCommand), for notes from the conversation (server/notes.ts).
//
// It runs the session's own driver (server/bridge.ts) with BridgeOpts.fork: Codex forks the
// thread as ephemeral (thread/fork), so its history does not keep the fork; an ACP agent that can
// fork (Antigravity: session/fork) forks; one that cannot (Copilot, Gemini CLI) starts a new
// session that gets the conversation as text first (replayOf). The call runs in plan mode, and
// Codinger refuses any tool it asks for.

import { providerOf } from '../shared/providers.ts'
import type { AgentTokens, Event } from '../shared/types.ts'
import { spawnBridge } from './bridge.ts'
import { NO_TOKENS, addTokens } from './agentusage.ts'
import { agentCost } from './agentprices.ts'
import type { Session } from './session.ts'

const TIMEOUT = 5 * 60_000
const REPLAY_MAX = 200_000   // characters of the conversation an agent that cannot fork gets, the newest

// The conversation as text, for an agent that cannot fork: your messages, the agent's text, and one
// line for each tool call. The newest part, when it is long.
export function replayOf(ev: Event[]): string {
  const out: string[] = []
  for (const e of ev) {
    if (e.t === 'user') {
      const text = e.parts.map((p) => 'text' in p && typeof p.text === 'string' ? p.text : '').filter(Boolean).join('\n')
      if (text.trim()) out.push(`[user]\n${text.trim()}`)
    } else if (e.t === 'assistant') {
      for (const b of e.blocks) {
        if (b.type === 'text' && b.text.trim()) out.push(`[agent]\n${b.text.trim()}`)
        else if (b.type === 'tool_use') {
          const i = (b.input ?? {}) as Record<string, unknown>
          const what = String(i.command ?? i.file_path ?? i.description ?? '').split('\n')[0].slice(0, 200)
          out.push(`[tool ${b.name}${what ? `: ${what}` : ''}]`)
        }
      }
    }
  }
  const all = out.join('\n\n')
  return all.length > REPLAY_MAX ? `[… the earlier part is left out]\n\n${all.slice(-REPLAY_MAX)}` : all
}

export type AgentCallResult = { text: string; tokens: AgentTokens; usd: number | null; error?: string }

export function agentCall(s: Session, prompt: string): Promise<AgentCallResult> {
  const m = s.meta
  return new Promise((resolve) => {
    let b: ReturnType<typeof spawnBridge>
    try { b = spawnBridge(providerOf(m), s.agentCallOpts(replayOf(s.getEvents()))) } catch (e) {
      resolve({ text: '', tokens: { ...NO_TOKENS }, usd: null, error: (e as Error).message }); return
    }
    let text = '', tokens: AgentTokens = { ...NO_TOKENS }, model = m.model, done = false
    const finish = (error?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      b.kill()
      resolve({ text: text.trim(), tokens, usd: tokens.calls ? agentCost(providerOf(m), model, tokens) : null, ...(error ? { error } : {}) })
    }
    const timer = setTimeout(() => finish('The call took more than 5 minutes'), TIMEOUT)
    b.start((line) => {
      let msg: any
      try { msg = JSON.parse(line) } catch { return }
      if (msg.type === 'system' && msg.subtype === 'init' && msg.model) model = msg.model
      // The reply: the text of the last message that has text.
      else if (msg.type === 'assistant') {
        const t = (msg.message?.content ?? []).filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n')
        if (t.trim()) text = t
      }
      // Each call's own tokens: Codex's last call (its thread total would count the fork's history), an ACP turn.
      else if (msg.type === 'agent_usage') { const d = msg.last ?? msg.turn; if (d) tokens = addTokens(tokens, { ...d, calls: 1 }) }
      else if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
        b.write(JSON.stringify({ type: 'control_response', response: { request_id: msg.request_id, response: { behavior: 'deny', message: 'This call may not use tools.' } } }))
      }
      else if (msg.type === 'result') finish(msg.is_error ? String(msg.result ?? 'The call failed') : undefined)
    }, (code) => finish(`The ${providerOf(m)} process ended before its reply${code ? ` (code ${code})` : ''}`))
    b.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }))
  })
}
