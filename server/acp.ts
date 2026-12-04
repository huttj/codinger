// Sessions over the Agent Client Protocol (https://agentclientprotocol.com): Antigravity CLI
// (`agy acp`), Gemini CLI (`gemini --acp`) and Copilot CLI (`copilot --acp --stdio`).
// One JSON-RPC process holds one ACP session. See server/bridge.ts for how it meets Session.

import type { PermissionMode } from '../shared/types.ts'
import { Bridge, registerDriver, userParts, type BridgeOpts, type BridgeState } from './bridge.ts'
import type { Proc } from './proc.ts'

type Extra = {
  caps?: any                          // the agent's capabilities, from initialize
  modes?: string[]                    // the mode ids it offers
  loading?: boolean                   // session/load replays the history: ignore it
  tools?: Record<string, true>        // tool calls shown already
  waiting?: unknown[]                 // prompts sent while one runs
  instruct?: boolean                  // the agent cannot take a system prompt: send it with the first prompt
  perms?: { id: string; values: string[] }  // a config option for approvals (Copilot: allow_all off|auto|on)
  thought?: { id: string; values: string[] }  // a config option for the thinking level (Antigravity: thought_level)
}

// Codinger's permission modes, as the mode ids ACP agents use, best first.
// Copilot names its modes by URL (…/session-modes#agent): the part after # counts.
const MODES: Record<PermissionMode, string[]> = {
  default: ['default', 'agent'],
  acceptEdits: ['accept-edits', 'acceptEdits', 'autoEdit', 'auto_edit', 'agent'],
  auto: ['auto', 'accept-edits', 'acceptEdits', 'autoEdit', 'auto_edit', 'agent'],
  plan: ['plan'],
  bypassPermissions: ['yolo', 'bypassPermissions', 'bypass', 'auto', 'agent'],
}
// The same modes as values of an approvals option: auto is an LLM review, like Claude Code's auto mode.
const PERMS: Record<PermissionMode, string[]> = {
  default: ['off'], acceptEdits: ['off'], plan: ['off'], auto: ['auto', 'off'], bypassPermissions: ['on', 'auto', 'off'],
}

class Acp extends Bridge {
  private get x(): Extra { return (this.st.extra ??= {}) as Extra }

  protected open() {
    this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'codinger', title: 'Codinger', version: '0.1.0' },
    })
  }

  private sessionParams() {
    const append = this.x.caps?._meta?.antigravity?.systemPrompt?.append
    return {
      cwd: this.o.meta.cwd,
      mcpServers: this.o.mcpUrl ? [{ type: 'http', name: 'codinger', url: this.o.mcpUrl, headers: [] }] : [],
      ...(this.o.dirs.length && this.x.caps?.sessionCapabilities?.additionalDirectories ? { additionalDirectories: this.o.dirs } : {}),
      ...(append ? { _meta: { antigravity: { systemPrompt: { append: this.o.prompt } } } } : {}),
    }
  }

  private mode(mode: PermissionMode): string | undefined {
    const have = this.x.modes ?? []
    for (const want of MODES[mode] ?? []) { const id = have.find((m) => m === want || m.endsWith(`#${want}`)); if (id) return id }
    return undefined
  }

  protected fromAgent(msg: any) {
    // A response to one of ours.
    if (msg.id != null && !msg.method) return this.response(this.answered(msg.id), msg)
    // A request from the agent.
    if (msg.id != null) {
      const p = msg.params ?? {}
      if (msg.method === 'session/request_permission') {
        const tc = p.toolCall ?? {}
        this.showTool(tc)
        const options = (p.options ?? []).map((o: any) => ({ optionId: o.optionId, kind: o.kind }))
        // Codinger's own tools that Claude Code sessions get approved in advance (launchFor's --allowedTools).
        const once = options.find((o: any) => o.kind === 'allow_once')
        if (once && this.o.allowed.includes(claudeName(tc.name ?? ''))) { this.respond(msg.id, { outcome: { outcome: 'selected', optionId: once.optionId } }); return }
        this.ask(`acp-${msg.id}`, { rpc: msg.id, kind: 'perm', options }, toolName(tc), toolInput(tc),
          { toolUseId: tc.toolCallId, canAlways: options.some((o: any) => o.kind === 'allow_always'), description: tc.title })
      } else this.fail(msg.id, `Codinger does not handle ${msg.method}`)
      return
    }
    if (msg.method !== 'session/update' || this.x.loading) return
    const u = msg.params?.update ?? {}
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': if (u.content?.type === 'text') this.delta(u.content.text); return
      case 'agent_thought_chunk': if (u.content?.type === 'text') this.think(u.content.text); return
      case 'tool_call':
      case 'tool_call_update': {
        this.showTool(u)
        if (u.status === 'completed' || u.status === 'failed') {
          const text = contentText(u.content) || (u.rawOutput != null ? (typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput)) : '')
          this.toolResult(u.toolCallId, text, u.status === 'failed')
        }
        return
      }
      case 'usage_update': if (typeof u.used === 'number') this.context(u.used, u.size); return
      case 'available_commands_update':
        this.emit({ type: 'control_response', response: { request_id: `init-${this.o.meta.id}`, response: {
          commands: (u.availableCommands ?? []).map((c: any) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '' })),
        } } })
        return
      case 'current_mode_update': return
    }
  }

  // A tool call, shown once as claude shows a tool use.
  private showTool(tc: any) {
    const id = tc.toolCallId
    if (!id || this.x.tools?.[id]) return
    ;(this.x.tools ??= {})[id] = true
    this.toolUse(id, toolName(tc), toolInput(tc))
  }

  private response(method: string | undefined, msg: any) {
    const r = msg.result ?? {}
    if (msg.error) {
      const text = String(msg.error.message ?? 'error') + (msg.error.data?.details ? `: ${msg.error.data.details}` : '')
      if (method === 'session/prompt') { this.st.busy = Math.max(0, this.st.busy - 1); this.done(text); this.sendWaiting(); return }
      if (method === 'session/set_mode' || method === 'session/set_model' || method === 'session/set_config_option') { this.notice(`${method}: ${text}`); return }
      // initialize or the session itself failed: the turn waiting on it ends with the error.
      this.st.queue = []
      this.done(text)
      return
    }
    switch (method) {
      case 'initialize': {
        this.x.caps = r.agentCapabilities ?? {}
        this.x.instruct = !this.x.caps?._meta?.antigravity?.systemPrompt?.append
        const sid = this.st.sid
        if (sid && this.x.caps.sessionCapabilities?.resume) this.request('session/resume', { sessionId: sid, ...this.sessionParams() })
        else if (sid && this.x.caps.loadSession) { this.x.loading = true; this.request('session/load', { sessionId: sid, ...this.sessionParams() }) }
        else this.request('session/new', this.sessionParams())
        return
      }
      case 'session/new': case 'session/resume': case 'session/load': {
        this.x.loading = false
        const sid = r.sessionId ?? this.st.sid
        this.x.modes = (r.modes?.availableModes ?? []).map((m: any) => m.id)
        const model = this.o.meta.model
        this.applyChoices(sid, r, model, this.o.meta.effort)
        const mode = this.mode(this.st.mode)
        if (mode && mode !== r.modes?.currentModeId) this.request('session/set_mode', { sessionId: sid, modeId: mode })
        const perms = (r.configOptions ?? []).find((o: any) => o.category === 'permissions' && o.type === 'select')
        if (perms) {
          this.x.perms = { id: perms.id, values: (perms.options ?? []).map((o: any) => o.value) }
          const v = this.permValue(this.st.mode)
          if (v && v !== perms.currentValue) this.request('session/set_config_option', { sessionId: sid, configId: perms.id, value: v })
        }
        // A resumed session had the instructions in its first prompt.
        if (method !== 'session/new') this.x.instruct = false
        this.opened(sid, model ?? r.models?.currentModelId ?? null)
        return
      }
      case 'session/prompt': {
        this.st.busy = Math.max(0, this.st.busy - 1)
        const stop = r.stopReason
        this.done(stop === 'refusal' ? 'The agent refused this request.' : stop === 'max_tokens' ? 'The reply reached the token limit.' : undefined, stop === 'cancelled')
        this.sendWaiting()
        return
      }
    }
  }

  protected prompt(content: any) {
    const { text, images } = userParts(content)
    const blocks: any[] = []
    if (this.x.instruct) { blocks.push({ type: 'text', text: `<instructions from="Codinger">\n${this.o.prompt}\n</instructions>` }); this.x.instruct = false }
    for (const t of text) blocks.push({ type: 'text', text: t })
    if (this.x.caps?.promptCapabilities?.image) for (const i of images) blocks.push({ type: 'image', mimeType: i.mediaType, data: i.data })
    // One prompt at a time: the next goes when this one ends.
    if (this.st.busy) { (this.x.waiting ??= []).push(blocks); return }
    this.sendPrompt(blocks)
  }

  private sendPrompt(blocks: unknown[]) {
    this.st.busy++
    this.turnStart()
    this.request('session/prompt', { sessionId: this.st.sid, prompt: blocks })
  }

  private sendWaiting() {
    const next = this.x.waiting?.shift()
    if (next) this.sendPrompt(next as unknown[])
  }

  protected interrupt() {
    if (!this.st.sid) return
    this.x.waiting = []
    // Open permission questions end as cancelled, as ACP asks of a client that cancels.
    for (const [k, a] of Object.entries(this.st.asks)) { this.respond(a.rpc, { outcome: { outcome: 'cancelled' } }); delete this.st.asks[k]; this.emit({ type: 'control_cancel_request', request_id: k }) }
    this.notify('session/cancel', { sessionId: this.st.sid })
  }

  // The model and the thinking level asked for: through the agent's config options when it has
  // them (Antigravity: model gemini-4-hydrogen, thought_level high), else session/set_model.
  private applyChoices(sid: string, r: any, model: string | null, effort: string | undefined) {
    const opts: any[] = r.configOptions ?? []
    const opt = (cat: string) => opts.find((o) => o.category === cat && o.type === 'select')
    const has = (o: any, v: string) => (o?.options ?? []).some((x: any) => x.value === v)
    const m = opt('model'), t = opt('thought_level')
    if (t) this.x.thought = { id: t.id, values: (t.options ?? []).map((o: any) => o.value) }
    if (model) {
      if (has(m, model)) { if (m.currentValue !== model) this.request('session/set_config_option', { sessionId: sid, configId: m.id, value: model }) }
      else if (r.models?.currentModelId !== model) this.request('session/set_model', { sessionId: sid, modelId: model })
    }
    if (effort && has(t, effort) && t.currentValue !== effort) this.request('session/set_config_option', { sessionId: sid, configId: t.id, value: effort })
  }

  protected setEffort(effort: string | undefined) {
    const t = this.x.thought
    if (effort && t?.values.includes(effort) && this.st.ready) this.request('session/set_config_option', { sessionId: this.st.sid, configId: t.id, value: effort })
  }

  private permValue(mode: PermissionMode): string | undefined {
    return PERMS[mode]?.find((v) => this.x.perms?.values.includes(v))
  }

  protected setMode(mode: PermissionMode) {
    if (!this.st.ready) return
    const id = this.mode(mode)
    if (id) this.request('session/set_mode', { sessionId: this.st.sid, modeId: id })
    const v = this.permValue(mode)
    if (v && this.x.perms) this.request('session/set_config_option', { sessionId: this.st.sid, configId: this.x.perms.id, value: v })
  }

  protected answer(key: string, allow: boolean, always: boolean) {
    const a = this.st.asks[key]
    if (!a) return
    delete this.st.asks[key]
    const o = a.options ?? []
    const pick = allow
      ? o.find((x) => x.kind === (always ? 'allow_always' : 'allow_once')) ?? o.find((x) => x.kind.startsWith('allow'))
      : o.find((x) => x.kind === 'reject_once') ?? o.find((x) => x.kind.startsWith('reject'))
    this.respond(a.rpc, pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } })
  }
}

// A tool's name: its own, else its ACP kind as Claude Code names that kind of tool (Copilot sends
// only a title, which is the command itself).
const KINDS: Record<string, string> = { execute: 'Bash', edit: 'Edit', read: 'Read', search: 'Grep', fetch: 'WebFetch', delete: 'Delete', move: 'Move' }
const toolName = (tc: any): string => tc.name ?? KINDS[tc.kind] ?? tc.title ?? tc.kind ?? 'tool'

// A tool call's input for the transcript: what it does first (toolSummary reads command, file_path, description).
function toolInput(tc: any): Record<string, unknown> {
  const raw = tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : tc.args && typeof tc.args === 'object' ? tc.args : {}
  const file = tc.locations?.[0]?.path
  return { ...(tc.kind === 'execute' && tc.title ? { command: tc.title } : {}), ...(file ? { file_path: file } : {}), ...(tc.title ? { description: tc.title } : {}), ...raw }
}

// An ACP agent's name for an MCP tool (mcp_codinger_set_title) as Claude Code names it (mcp__codinger__set_title).
const claudeName = (name: string) => name.replace(/^mcp_+([a-z0-9-]+?)_+/i, 'mcp__$1__')

function contentText(content: any): string {
  if (!Array.isArray(content)) return ''
  return content.map((c: any) => c.type === 'content' && c.content?.type === 'text' ? c.content.text
    : c.type === 'diff' ? `${c.path}\n${c.newText ?? ''}`.slice(0, 4000) : c.type === 'terminal' ? `[terminal ${c.terminalId}]` : '').filter(Boolean).join('\n')
}

function make(proc: Proc, o: BridgeOpts, state?: BridgeState) { return new Acp(proc, o, state) }

registerDriver('antigravity', { args: (o) => ['acp', ...(o.meta.permissionMode === 'bypassPermissions' ? ['--dangerously-skip-permissions'] : [])], make })
registerDriver('gemini', { args: () => ['--acp'], make })
registerDriver('copilot', { args: (o) => ['--acp', '--stdio', ...(o.meta.model ? ['--model', o.meta.model] : []), ...(o.meta.effort ? ['--reasoning-effort', o.meta.effort] : [])], make })
