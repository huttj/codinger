// A session on an agent CLI other than Claude Code. The CLI runs as a long-lived JSON-RPC
// server (Codex: app-server; Antigravity, Gemini and Copilot CLI: the Agent Client Protocol).
// A Bridge stands where Session expects a claude process: it takes the lines Session writes
// for claude's stream-JSON input (a user message, an interrupt, a permission answer) and
// sends the CLI the matching requests, and it turns what the CLI sends into the lines claude
// would print (text deltas, assistant messages, tool results, permission requests, results).
// So Session keeps one code path for its transcript, status and permissions.
//
// The CLI runs under Proc, so a busy one outlives a server restart like claude does. All of
// a Bridge's own state is plain data (state()), handed on with the process.

import type { McpCommand } from './chrome.ts'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { AgentLimits, AgentTokens, PermissionMode, SessionMeta } from '../shared/types.ts'
import type { ProviderId } from '../shared/providers.ts'
import { Proc } from './proc.ts'

// What Session needs of its process: a claude Proc, or a Bridge over another CLI's Proc.
export interface Channel {
  readonly key: string
  readonly waits?: boolean   // it holds a message of yours for its next turn
  start(onLine: (line: string) => void, onExit: (code: number | null, signal: NodeJS.Signals | null) => void): void
  write(s: string): void
  kill(): void
  stderrTail(): string
  handoff(id: string, state: unknown): void
}

export type BridgeOpts = {
  meta: SessionMeta
  bin: string
  prompt: string          // Codinger's system prompt, added to the CLI's own
  mcpUrl: string | null   // Codinger's MCP server for this session (HTTP)
  dirs: string[]          // more folders it may write to (the artifacts folder)
  servers: Record<string, McpCommand>   // more MCP servers the session has on (server/chrome.ts)
  allowed: string[]       // tools approved in advance, as claude names them (mcp__codinger__set_title)
  env: NodeJS.ProcessEnv
  // A one-off call on the conversation (server/agentcall.ts): the CLI forks it and does not keep the
  // fork. replay: the conversation as text, for a CLI that cannot fork (it starts a new session).
  fork?: { replay: string }
}

// The bridge's state, plain data, so it survives a handoff.
export type BridgeState = {
  sid: string | null                  // the CLI's session or thread id
  ready: boolean                      // the session is open, so prompts can go
  next: number                        // the next JSON-RPC id
  calls: Record<string, string>       // our open requests: id → method
  queue: unknown[]                    // Session's input lines that wait for ready
  text: string; thinking: string      // the assistant message so far
  model: string | null
  window: number | null
  turn: string | null                 // Codex: the running turn's id
  busy: number                        // prompts sent and not yet answered
  started: number                     // when the running turn started
  asks: Record<string, { rpc: string | number; kind: string; options?: { optionId: string; kind: string }[] }>
  mode: PermissionMode
  extra?: Record<string, unknown>     // a driver's own fields
}

export abstract class Bridge implements Channel {
  protected st: BridgeState
  private onLine: (line: string) => void = () => {}

  protected proc: Proc
  protected o: BridgeOpts

  constructor(proc: Proc, o: BridgeOpts, state?: BridgeState) {
    this.proc = proc
    this.o = o
    this.st = state ?? {
      sid: o.meta.started ? o.meta.claudeSessionId : null, ready: false, next: 1, calls: {}, queue: [],
      text: '', thinking: '', model: o.meta.model, window: null, turn: null, busy: 0, started: 0, asks: {}, mode: o.meta.permissionMode,
    }
  }

  // A prompt sent during a turn waits here, and goes out when the turn ends (Codex, ACP).
  get waits() { return !!(this.st.extra as { waiting?: unknown[] } | undefined)?.waiting?.length }
  get key() { return this.proc.key }
  kill() { this.proc.kill() }
  stderrTail() { return this.proc.stderrTail() }
  handoff(id: string, state: unknown) { this.proc.handoff(id, { ...(state as object), bridge: this.st }) }

  start(onLine: (line: string) => void, onExit: (code: number | null, signal: NodeJS.Signals | null) => void) {
    this.onLine = onLine
    this.proc.start((line) => {
      if (!line.trim()) return
      let msg: any
      try { msg = JSON.parse(line) } catch { return }   // a CLI's own log line
      try { this.fromAgent(msg) } catch (e) { console.error(`[${this.o.meta.id}] bridge`, e) }
    }, onExit)
    if (!this.st.ready && !Object.keys(this.st.calls).length) this.open()
  }

  // A line Session wrote for claude's stream-JSON input.
  write(s: string) {
    for (const line of s.split('\n')) {
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (!this.st.ready && msg.type === 'user') { this.st.queue.push(msg); continue }
      try { this.fromSession(msg) } catch (e) { this.emit({ type: 'result', is_error: true, num_turns: 0, result: (e as Error).message }) }
    }
  }

  // ---- to be written by each driver -------------------------------------
  protected abstract open(): void                    // start or resume the CLI's session
  protected abstract fromAgent(msg: any): void        // a JSON-RPC message from the CLI
  protected abstract prompt(content: any, uuid?: string): void   // a user message (claude content: string or blocks) and its id
  protected abstract interrupt(): void
  protected abstract setMode(mode: PermissionMode): void
  protected abstract answer(key: string, allow: boolean, always: boolean): void
  // A new thinking level (Session.setEffort). Codex reads meta.effort at each turn, so by default nothing.
  protected setEffort(_effort: string | undefined) {}

  private fromSession(msg: any) {
    if (msg.type === 'user') { this.prompt(msg.message?.content ?? '', msg.uuid); return }
    if (msg.type === 'control_request') {
      const r = msg.request ?? {}
      if (r.subtype === 'interrupt') this.interrupt()
      else if (r.subtype === 'set_permission_mode') { this.st.mode = r.mode; this.setMode(r.mode) }
      else if (r.subtype === 'set_effort') this.setEffort(r.effort)
      // initialize: nothing to do, the command list comes with the session.
      return
    }
    if (msg.type === 'control_response') {
      const r = msg.response ?? {}
      const allow = r.response?.behavior === 'allow'
      this.answer(String(r.request_id), allow, allow && !!r.response?.updatedPermissions?.length)
    }
  }

  // The session is open: say so to Session, and send what waited.
  protected opened(sid: string, model: string | null) {
    this.st.sid = sid
    this.st.ready = true
    if (model) this.st.model = model
    this.emit({ type: 'system', subtype: 'init', session_id: sid, model: this.st.model })
    const q = this.st.queue
    this.st.queue = []
    for (const m of q) this.write(JSON.stringify(m))
  }

  // ---- JSON-RPC ----------------------------------------------------------
  protected request(method: string, params: unknown): number {
    const id = this.st.next++
    this.st.calls[id] = method
    this.send({ jsonrpc: '2.0', id, method, params })
    return id
  }
  protected notify(method: string, params: unknown) { this.send({ jsonrpc: '2.0', method, params }) }
  protected respond(id: string | number, result: unknown) { this.send({ jsonrpc: '2.0', id, result }) }
  protected fail(id: string | number, message: string) { this.send({ jsonrpc: '2.0', id, error: { code: -32601, message } }) }
  private send(o: unknown) { this.proc.write(JSON.stringify(o) + '\n') }

  // The method of the request a response answers, which it closes.
  protected answered(id: string | number): string | undefined {
    const m = this.st.calls[id]
    delete this.st.calls[id]
    return m
  }

  // ---- what Session reads (claude's stream-JSON output) ------------------
  protected emit(o: object) { this.onLine(JSON.stringify(o)) }

  protected delta(t: string) {
    if (!t) return
    if (!this.st.text) this.emit({ type: 'stream_event', event: { type: 'content_block_start' } })
    this.st.text += t
    this.emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })
  }

  protected think(t: string) { this.st.thinking += t }

  // The text and thinking so far as one assistant message, with more blocks after them.
  protected flush(more: object[] = []) {
    const blocks: object[] = []
    if (this.st.thinking.trim()) blocks.push({ type: 'thinking', thinking: this.st.thinking.trim() })
    if (this.st.text.trim()) blocks.push({ type: 'text', text: this.st.text })
    blocks.push(...more)
    this.st.text = ''
    this.st.thinking = ''
    if (blocks.length) this.emit({ type: 'assistant', message: { id: randomUUID(), model: this.st.model, content: blocks } })
  }

  protected toolUse(id: string, name: string, input: unknown) { this.flush([{ type: 'tool_use', id, name, input }]) }

  protected toolResult(id: string, text: string, isError = false) {
    this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] } })
  }

  protected context(used: number, window?: number | null) {
    if (window) this.st.window = window
    this.emit({ type: 'context', used, window: this.st.window })
  }

  // Tokens the CLI used (server/agentusage.ts): a turn's own, or the thread's total so far (Codex),
  // of which Session counts what grew.
  protected tokens(t: { turn?: AgentTokens; total?: AgentTokens; last?: AgentTokens }) { this.emit({ type: 'agent_usage', model: this.st.model, ...t }) }
  // How much of its account's plan limits the CLI reports used.
  protected limits(l: Omit<AgentLimits, 'at'> | null) { if (l) this.emit({ type: 'agent_limits', limits: l }) }   // or only its plan's name

  protected turnStart() { if (!this.st.started) this.st.started = Date.now() }

  // The turn ended: what is left of its text, then the result.
  protected done(error?: string, interrupted = false) {
    this.flush()
    const ms = this.st.started ? Date.now() - this.st.started : 0
    this.st.started = 0
    // Questions it asked and nobody answered are gone with the turn.
    for (const k of Object.keys(this.st.asks)) { delete this.st.asks[k]; this.emit({ type: 'control_cancel_request', request_id: k }) }
    this.emit({
      type: 'result', num_turns: 1, duration_ms: ms, is_error: !!error || interrupted, ...(error ? { result: error } : {}),
      modelUsage: this.st.window && this.st.model ? { [this.st.model]: { contextWindow: this.st.window } } : {},
    })
  }

  protected notice(text: string) { this.emit({ type: 'codinger_notice', text }) }

  // A permission request, as claude asks for one. key: the id Session answers with.
  protected ask(key: string, a: { rpc: string | number; kind: string; options?: { optionId: string; kind: string }[] }, tool: string, input: unknown, opts: { toolUseId?: string; canAlways?: boolean; description?: string } = {}) {
    this.st.asks[key] = a
    this.emit({
      type: 'control_request', request_id: key,
      request: { subtype: 'can_use_tool', tool_name: tool, input, ...(opts.toolUseId ? { tool_use_id: opts.toolUseId } : {}), description: opts.description, permission_suggestions: opts.canAlways ? [{ type: 'addRules' }] : [] },
    })
  }
}

// Text from the parts of a claude user message, and its images as data.
export function userParts(content: any): { text: string[]; images: { mediaType: string; data: string }[] } {
  if (typeof content === 'string') return { text: [content], images: [] }
  const text: string[] = [], images: { mediaType: string; data: string }[] = []
  for (const b of content ?? []) {
    if (b.type === 'text') text.push(b.text)
    else if (b.type === 'image' && b.source?.data) images.push({ mediaType: b.source.media_type, data: b.source.data })
  }
  return { text, images }
}

// Codinger's MCP URL and the extra folders, from the claude arguments launchFor builds.
export function fromClaudeArgs(args: string[]): { mcpUrl: string | null; dirs: string[]; allowed: string[] } {
  let mcpUrl: string | null = null
  const dirs: string[] = [], allowed: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allowedTools' && args[i + 1]) allowed.push(...args[i + 1].split(',').map((t) => t.trim()).filter(Boolean))
    if (args[i] === '--mcp-config') { try { mcpUrl = JSON.parse(args[i + 1]).mcpServers?.codinger?.url ?? null } catch { /* none */ } }
    if (args[i] === '--add-dir' && args[i + 1]) dirs.push(args[i + 1])
  }
  return { mcpUrl, dirs: dirs.filter((d) => fs.existsSync(d)), allowed }
}

type Driver = { args(o: BridgeOpts): string[]; make(proc: Proc, o: BridgeOpts, state?: BridgeState): Bridge }
const drivers: Partial<Record<ProviderId, Driver>> = {}
export function registerDriver(id: ProviderId, d: Driver) { drivers[id] = d }
export const hasDriver = (id: ProviderId) => !!drivers[id]

export function spawnBridge(id: ProviderId, o: BridgeOpts): Bridge {
  const d = drivers[id]
  if (!d) throw new Error(`Codinger cannot run ${id} sessions`)
  return d.make(Proc.spawn(o.bin, d.args(o), { cwd: o.meta.cwd, env: o.env }), o)
}

// A process a stopped server handed on, wrapped again with the state it had.
export function adoptBridge(id: ProviderId, proc: Proc, state: BridgeState, o: BridgeOpts): Bridge {
  const d = drivers[id]
  if (!d) throw new Error(`Codinger cannot run ${id} sessions`)
  return d.make(proc, o, state)
}
