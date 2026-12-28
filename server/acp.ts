// Sessions over the Agent Client Protocol (https://agentclientprotocol.com): Antigravity CLI
// (`agy acp`), Gemini CLI (`gemini --acp`) and Copilot CLI (`copilot --acp --stdio`).
// One JSON-RPC process holds one ACP session. See server/bridge.ts for how it meets Session.

import { createHash } from 'node:crypto'
import type { PermissionMode } from '../shared/types.ts'
import { PROVIDER_NAMES } from '../shared/providers.ts'
import { Bridge, registerDriver, userParts, type BridgeOpts, type BridgeState } from './bridge.ts'
import type { Proc } from './proc.ts'

type Extra = {
  caps?: any                          // the agent's capabilities, from initialize
  modes?: string[]                    // the mode ids it offers
  loading?: boolean                   // session/load replays the history: ignore it
  tools?: Record<string, string>      // tool calls shown already: id → the name they showed with
  waiting?: unknown[]                 // prompts sent while one runs
  instruct?: boolean                  // the agent cannot take a system prompt: send it with the next prompt
  compact?: boolean                   // the running prompt is a compaction
  replay?: string                     // a one-off call's conversation as text, for the first prompt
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
      mcpServers: [
        ...(this.o.mcpUrl ? [{ type: 'http', name: 'codinger', url: this.o.mcpUrl, headers: [] }] : []),
        ...Object.entries(this.o.servers).map(([name, s]) => ({ name, command: s.command, args: s.args, env: [] })),
      ],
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
        // Its name as the tool call showed it: Copilot's request names a Codinger tool set_title, its tool call codinger-set_title.
        const name = this.showTool(tc)
        const options = (p.options ?? []).map((o: any) => ({ optionId: o.optionId, kind: o.kind }))
        // Codinger's own tools that Claude Code sessions get approved in advance (launchFor's --allowedTools).
        const once = options.find((o: any) => o.kind === 'allow_once')
        if (once && this.o.allowed.includes(name)) { this.respond(msg.id, { outcome: { outcome: 'selected', optionId: once.optionId } }); return }
        this.ask(`acp-${msg.id}`, { rpc: msg.id, kind: 'perm', options }, name, toolInput(tc),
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
  private showTool(tc: any): string {
    const id = tc.toolCallId
    if (!id) return toolName(tc)
    const shown = this.x.tools?.[id]
    if (shown) return typeof shown === 'string' ? shown : toolName(tc)   // true: state from an older version
    const name = toolName(tc)
    ;(this.x.tools ??= {})[id] = name
    this.toolUse(id, name, toolInput(tc))
    return name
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
        // A one-off call: a fork when the agent can fork, else a new session that gets the conversation as text.
        if (this.o.fork) {
          if (sid && this.x.caps.sessionCapabilities?.fork) { this.x.instruct = false; this.request('session/fork', { sessionId: sid, ...this.sessionParams() }) }
          else { this.x.replay = this.o.fork.replay; this.request('session/new', this.sessionParams()) }
          return
        }
        if (sid && this.x.caps.sessionCapabilities?.resume) this.request('session/resume', { sessionId: sid, ...this.sessionParams() })
        else if (sid && this.x.caps.loadSession) { this.x.loading = true; this.request('session/load', { sessionId: sid, ...this.sessionParams() }) }
        else {
          if (sid) this.notice(`${PROVIDER_NAMES[this.o.meta.provider ?? 'claude'].cli} cannot resume a conversation, so this message starts a new one. It does not know what was said above.`)
          this.request('session/new', this.sessionParams())
        }
        return
      }
      case 'session/new': case 'session/resume': case 'session/load': case 'session/fork': {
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
        // Antigravity names its account's plan (Google AI Pro · Trial): what Settings suggests a price for.
        const tier = r._meta?.antigravity?.tier?.name
        if (tier) this.limits({ plan: String(tier) })
        // A resumed session has the instructions from an earlier prompt: it gets them again only when they changed.
        if (method !== 'session/new' && method !== 'session/fork' && this.o.meta.promptSent === promptHash(this.o.prompt)) this.x.instruct = false
        this.opened(sid, model ?? r.models?.currentModelId ?? null)
        return
      }
      case 'session/prompt': {
        this.st.busy = Math.max(0, this.st.busy - 1)
        const stop = r.stopReason
        if (this.x.compact && stop === 'end_turn') this.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual' } })
        this.x.compact = false
        if (r.usage) this.tokens({ turn: turnTokens(r.usage) })
        this.done(stop === 'refusal' ? 'The agent refused this request.' : stop === 'max_tokens' ? 'The reply reached the token limit.' : undefined, stop === 'cancelled')
        this.sendWaiting()
        return
      }
    }
  }

  protected prompt(content: any) {
    const { text, images } = userParts(content)
    const blocks: any[] = []
    // A command goes alone, as the agent's slash command. Gemini CLI calls /compact /compress.
    const command = text.length === 1 && !images.length && /^\/\S/.test(text[0].trim())
    if (command) {
      const t = this.o.meta.provider === 'gemini' ? text[0].trim().replace(/^\/compact\b/, '/compress') : text[0].trim()
      this.x.compact = /^\/(compact|compress)\b/.test(t)
      blocks.push({ type: 'text', text: t })
    } else {
      if (this.x.instruct) {
        const again = !!this.o.meta.promptSent
        blocks.push({ type: 'text', text: `<instructions from="Codinger"${again ? ' replace="earlier instructions"' : ''}>\n${this.o.prompt}\n</instructions>` })
        if (!this.o.fork) this.o.meta.promptSent = promptHash(this.o.prompt)
        this.x.instruct = false
      }
      // A one-off call on an agent that cannot fork: the conversation so far, as text, before the request.
      if (this.x.replay) { blocks.push({ type: 'text', text: `<conversation from="Codinger">\n${this.x.replay}\n</conversation>` }); this.x.replay = undefined }
      for (const t of text) blocks.push({ type: 'text', text: t })
    }
    if (this.x.caps?.promptCapabilities?.image) for (const i of images) blocks.push({ type: 'image', mimeType: i.mediaType, data: i.data })
    else if (images.length) this.notice(`${PROVIDER_NAMES[this.o.meta.provider ?? 'claude'].cli} cannot take images, so it got only their file paths.`)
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

// A tool's name as Claude Code names it, because Codinger reads the names (the transcript's cards,
// who changed a file, the tools approved in advance). Codinger's MCP tools: Antigravity names
// them mcp_codinger_set_title, Copilot codinger-set_title (in the title). Other tools: their ACP
// kind as Claude Code names that kind of tool (Antigravity's run_command is Bash), else their own name.
const KINDS: Record<string, string> = { execute: 'Bash', edit: 'Edit', read: 'Read', search: 'Grep', fetch: 'WebFetch', delete: 'Delete', move: 'Move' }
const MCP = /^(?:mcp_+)?(codinger)(?:-|_+)([a-z][a-z0-9_]*)$/i
// Antigravity shows a call of an MCP tool as a shell command, "MCP Tool set_look", with the server, the
// tool and its arguments in the input. A real shell command has a command line there.
function mcpCall(tc: any): { name: string; args: Record<string, unknown> } | null {
  const r = tc.rawInput
  if (!r || typeof r !== 'object' || typeof r.ServerName !== 'string' || typeof r.ToolName !== 'string' || 'CommandLine' in r || tc.title !== `MCP Tool ${r.ToolName}`) return null
  return { name: `mcp__${r.ServerName}__${r.ToolName}`, args: r.Arguments && typeof r.Arguments === 'object' ? r.Arguments : {} }
}
function toolName(tc: any): string {
  const call = mcpCall(tc)
  if (call) return call.name
  if (tc.kind !== 'execute') for (const n of [tc.name, tc.title]) {
    const m = typeof n === 'string' ? n.match(MCP) : null
    if (m) return `mcp__${m[1].toLowerCase()}__${m[2]}`
  }
  return KINDS[tc.kind] ?? tc.name ?? tc.title ?? tc.kind ?? 'tool'
}

// A tool call's input for the transcript: what it does first (toolSummary reads command, file_path, description).
function toolInput(tc: any): Record<string, unknown> {
  const call = mcpCall(tc)
  if (call) return call.args
  const raw = tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : tc.args && typeof tc.args === 'object' ? tc.args : {}
  const file = tc.locations?.[0]?.path
  return { ...(tc.kind === 'execute' && tc.title ? { command: tc.title } : {}), ...(file ? { file_path: file } : {}), ...(tc.title ? { description: tc.title } : {}), ...raw }
}

// A turn's usage (session/prompt): agents differ in whether inputTokens counts the cached part.
// Copilot's does (its total is input + output); Antigravity's does not (its total adds the cached part).
function turnTokens(u: any) {
  const input = u.inputTokens ?? 0, read = u.cachedReadTokens ?? 0, output = u.outputTokens ?? 0
  const apart = u.totalTokens != null && Math.abs(input + read + output - u.totalTokens) <= (u.thoughtTokens ?? 0) + 1
  return { calls: 1, input: apart ? input : Math.max(0, input - read), read, write: u.cachedWriteTokens ?? 0, output, reasoning: u.thoughtTokens ?? 0 }
}

const promptHash = (p: string) => createHash('sha1').update(p).digest('hex').slice(0, 16)

function contentText(content: any): string {
  if (!Array.isArray(content)) return ''
  return content.map((c: any) => c.type === 'content' && c.content?.type === 'text' ? c.content.text
    : c.type === 'diff' ? `${c.path}\n${c.newText ?? ''}`.slice(0, 4000) : c.type === 'terminal' ? `[terminal ${c.terminalId}]` : '').filter(Boolean).join('\n')
}

function make(proc: Proc, o: BridgeOpts, state?: BridgeState) { return new Acp(proc, o, state) }

registerDriver('antigravity', { args: (o) => ['acp', ...(o.meta.permissionMode === 'bypassPermissions' ? ['--dangerously-skip-permissions'] : [])], make })
registerDriver('gemini', { args: () => ['--acp'], make })
registerDriver('copilot', { args: (o) => ['--acp', '--stdio', ...(o.meta.model ? ['--model', o.meta.model] : []), ...(o.meta.effort ? ['--reasoning-effort', o.meta.effort] : [])], make })
