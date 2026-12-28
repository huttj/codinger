// Sessions on Codex, through `codex app-server`: the JSON-RPC protocol Codex's IDE
// extension uses. One process holds one Codex thread. Types: `codex app-server
// generate-ts`. See server/bridge.ts for how it meets Session.

import type { PermissionMode } from '../shared/types.ts'
import { Bridge, registerDriver, userParts, type BridgeOpts, type BridgeState } from './bridge.ts'
import { codexLimits } from './agentusage.ts'
import type { Proc } from './proc.ts'

// waiting: prompts sent while a turn runs, each with the id of Session's message (an older state has bare inputs).
// uuid: the message whose turn/start is out; its turn id goes to Session (agent_turn), for a rewind.
type Extra = { waiting?: ({ input: unknown[]; uuid?: string } | unknown[])[]; compact?: boolean; files?: Record<string, number>; uuid?: string }

// Codinger's permission modes as Codex approval and sandbox settings. Auto mode sends
// approvals to Codex's own reviewer, as Claude Code's auto mode uses a classifier.
function policy(mode: PermissionMode, dirs: string[]) {
  const write = { type: 'workspaceWrite', writableRoots: dirs, networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  switch (mode) {
    case 'bypassPermissions': return { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
    case 'plan': return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
    case 'default': return { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write', sandboxPolicy: write }
    case 'acceptEdits': return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', sandboxPolicy: write }
    default: return { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', sandboxPolicy: write }
  }
}

class Codex extends Bridge {
  private get x(): Extra { return (this.st.extra ??= {}) as Extra }

  protected open() {
    this.request('initialize', { clientInfo: { name: 'codinger', title: 'Codinger', version: '0.1.0' }, capabilities: null })
  }

  private threadParams() {
    const { approvalPolicy, approvalsReviewer, sandbox } = policy(this.st.mode, this.o.dirs)
    return {
      ...(this.o.meta.model ? { model: this.o.meta.model } : {}),
      cwd: this.o.meta.cwd, approvalPolicy, approvalsReviewer, sandbox,
      developerInstructions: this.o.prompt,
      config: {
        // Codinger's tools, which it approves itself.
        mcp_servers: {
          ...(this.o.mcpUrl ? { codinger: { url: this.o.mcpUrl, default_tools_approval_mode: 'approve' } } : {}),
          // The first start of a server can download it (npx).
          ...Object.fromEntries(Object.entries(this.o.servers).map(([n, s]) => [n, { command: s.command, args: s.args, startup_timeout_sec: 60 }])),
        },
        sandbox_workspace_write: { writable_roots: this.o.dirs, network_access: true },
        ...(this.o.meta.effort ? { model_reasoning_effort: this.o.meta.effort } : {}),
      },
    }
  }

  protected fromAgent(msg: any) {
    if (msg.id != null && !msg.method) return this.response(this.answered(msg.id), msg)
    const p = msg.params ?? {}
    if (msg.id != null) return this.serverRequest(msg.id, msg.method, p)
    switch (msg.method) {
      case 'turn/started': this.st.turn = p.turn?.id ?? this.st.turn; this.turnStart(); return
      case 'item/agentMessage/delta': this.delta(p.delta ?? ''); return
      case 'item/reasoning/summaryTextDelta': this.think(p.delta ?? ''); return
      case 'item/reasoning/summaryPartAdded': this.think('\n\n'); return
      case 'item/started': return this.itemStarted(p.item ?? {})
      case 'item/completed': return this.itemCompleted(p.item ?? {})
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage ?? {}
        if (u.last) this.context(u.last.totalTokens ?? (u.last.inputTokens ?? 0) + (u.last.outputTokens ?? 0), u.modelContextWindow)
        // Codex's input counts the cached part too.
        // The thread's total (what Session counts) and the last call's own (what a one-off call counts, server/agentcall.ts).
        const conv = (x: any) => ({
          calls: 0, input: Math.max(0, (x.inputTokens ?? 0) - (x.cachedInputTokens ?? 0)), read: x.cachedInputTokens ?? 0,
          write: x.cacheWriteInputTokens ?? 0, output: x.outputTokens ?? 0, reasoning: x.reasoningOutputTokens ?? 0,
        })
        if (u.total) this.tokens({ total: conv(u.total), ...(u.last ? { last: conv(u.last) } : {}) })
        return
      }
      case 'account/rateLimits/updated': this.limits(codexLimits(p.rateLimits)); return
      case 'model/rerouted': if (p.toModel ?? p.model) this.st.model = p.toModel ?? p.model; return
      case 'turn/completed': {
        const t = p.turn ?? {}
        this.st.turn = null
        this.st.busy = 0
        this.done(t.status === 'failed' ? (t.error?.message ?? 'The turn failed.') : undefined, t.status === 'interrupted')
        const next = this.x.waiting?.shift()
        if (next) Array.isArray(next) ? this.startTurn(next) : this.startTurn(next.input, next.uuid)
        return
      }
    }
  }

  private itemStarted(item: any) {
    switch (item.type) {
      case 'commandExecution': return this.toolUse(item.id, 'Bash', { command: item.command, ...(item.cwd && item.cwd !== this.o.meta.cwd ? { cwd: item.cwd } : {}) })
      // One Edit for each file, as Claude Code edits one file in each call: Codinger reads file_path.
      case 'fileChange': {
        const changes: any[] = item.changes?.length ? item.changes : [{ path: '', kind: { type: 'update' } }]
        ;(this.x.files ??= {})[item.id] = changes.length
        changes.forEach((c, i) => this.toolUse(fileUseId(item.id, i), c.kind?.type === 'delete' ? 'Delete' : 'Edit', {
          file_path: c.path, ...(c.kind?.move_path ? { move_to: c.kind.move_path } : {}), ...(c.diff ? { diff: c.diff } : {}),
        }))
        return
      }
      case 'mcpToolCall': return this.toolUse(item.id, `mcp__${item.server}__${item.tool}`, item.arguments ?? {})
      case 'dynamicToolCall': return this.toolUse(item.id, item.tool, item.arguments ?? {})
      case 'webSearch': return this.toolUse(item.id, 'WebSearch', { query: item.query ?? '' })
    }
  }

  private itemCompleted(item: any) {
    switch (item.type) {
      case 'agentMessage':
        // No deltas came (an older Codex, or a message sent whole): the text is here.
        if (!this.st.text && item.text) this.delta(item.text)
        this.flush()
        return
      case 'reasoning':
        if (!this.st.thinking) this.think([...(item.summary ?? []), ...(item.summary?.length ? [] : item.content ?? [])].join('\n\n'))
        return
      case 'commandExecution':
        return this.toolResult(item.id, item.aggregatedOutput ?? '', item.status === 'failed' || item.status === 'declined' || (item.exitCode != null && item.exitCode !== 0))
      case 'fileChange': {
        const n = this.x.files?.[item.id] ?? 1
        if (this.x.files) delete this.x.files[item.id]
        const changes: any[] = item.changes ?? []
        for (let i = 0; i < n; i++) this.toolResult(fileUseId(item.id, i), `${item.status}${changes[i] ? `: ${changes[i].kind?.type ?? ''} ${changes[i].path}` : ''}`, item.status !== 'completed')
        return
      }
      case 'mcpToolCall': {
        const text = item.error ? String(item.error.message ?? JSON.stringify(item.error)) : (item.result?.content ?? []).map((c: any) => c.type === 'text' ? c.text : `[${c.type}]`).join('\n')
        return this.toolResult(item.id, text, !!item.error)
      }
      case 'dynamicToolCall':
        return this.toolResult(item.id, (item.contentItems ?? []).map((c: any) => c.text ?? `[${c.type}]`).join('\n'), item.success === false)
      case 'webSearch': return this.toolResult(item.id, '')
      case 'contextCompaction':
        this.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: this.x.compact ? 'manual' : 'auto' } })
        this.x.compact = false
        return
    }
  }

  // Codex asks before a command or a file change, as claude asks for a permission.
  private serverRequest(id: string | number, method: string, p: any) {
    const key = `cx-${id}`
    switch (method) {
      case 'item/commandExecution/requestApproval':
        return this.ask(key, { rpc: id, kind: 'cmd' }, 'Bash', { command: p.command ?? '', ...(p.cwd ? { cwd: p.cwd } : {}) }, { toolUseId: p.itemId, canAlways: true, description: p.reason ?? undefined })
      case 'item/fileChange/requestApproval':
        return this.ask(key, { rpc: id, kind: 'file' }, 'Edit', { file_path: p.grantRoot ?? '', ...(p.reason ? { description: p.reason } : {}) }, { toolUseId: p.itemId ? fileUseId(p.itemId, 0) : undefined, canAlways: true, description: p.reason ?? undefined })
      // A url request (a sign-in to a ChatGPT app, for example) asks the user to open its page first.
      case 'mcpServer/elicitation/request':
        return this.ask(key, { rpc: id, kind: 'elicit' }, `MCP ${p.serverName ?? ''}`.trim(), { description: p.message ?? '', ...(p.mode === 'url' && p.url ? { url: p.url } : {}) }, { description: p.message ?? undefined })
      default:
        return this.fail(id, `Codinger does not handle ${method}`)
    }
  }

  private response(method: string | undefined, msg: any) {
    const r = msg.result ?? {}
    if (msg.error) {
      const text = String(msg.error.message ?? 'error')
      if (method === 'turn/start') { this.st.busy = 0; this.done(text); return }
      if (method === 'turn/interrupt' || method === 'account/rateLimits/read') return
      this.st.queue = []
      this.done(text)
      return
    }
    switch (method) {
      case 'initialize':
        this.notify('initialized', {})
        this.request('account/rateLimits/read', {})
        // A one-off call: a fork that Codex does not keep. A rewind (meta.resumeAt): a fork through the last turn to keep.
        if (this.st.sid && this.o.fork) this.request('thread/fork', { threadId: this.st.sid, ephemeral: true, excludeTurns: true, ...this.threadParams(), approvalPolicy: 'never', sandbox: 'read-only' })
        else if (this.st.sid && this.o.meta.resumeAt) this.request('thread/fork', { threadId: this.st.sid, lastTurnId: this.o.meta.resumeAt, excludeTurns: true, ...this.threadParams() })
        else if (this.st.sid) this.request('thread/resume', { threadId: this.st.sid, excludeTurns: true, ...this.threadParams() })
        else this.request('thread/start', this.threadParams())
        return
      case 'thread/start': case 'thread/resume': case 'thread/fork':
        this.opened(r.thread?.id ?? this.st.sid, r.model ?? null)
        return
      case 'turn/start':
        this.st.turn = r.turn?.id ?? this.st.turn
        if (r.turn?.id && this.x.uuid) this.emit({ type: 'agent_turn', uuid: this.x.uuid, turn: r.turn.id })
        this.x.uuid = undefined
        return
      case 'account/rateLimits/read': this.limits(codexLimits(r.rateLimits)); return
    }
  }

  protected prompt(content: any, uuid?: string) {
    const { text, images } = userParts(content)
    // /compact compacts the thread; Codex's other slash commands belong to its terminal UI.
    if (text.length === 1 && /^\/compact\b/.test(text[0].trim()) && !images.length) {
      this.x.compact = true
      this.turnStart()
      this.request('thread/compact/start', { threadId: this.st.sid })
      return
    }
    const input: unknown[] = [
      ...text.map((t) => ({ type: 'text', text: t, text_elements: [] })),
      ...images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` })),
    ]
    if (this.st.turn || this.st.busy) { (this.x.waiting ??= []).push({ input, uuid }); return }
    this.startTurn(input, uuid)
  }

  private startTurn(input: unknown[], uuid?: string) {
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = policy(this.st.mode, this.o.dirs)
    this.st.busy = 1
    this.x.uuid = uuid
    this.turnStart()
    this.request('turn/start', { threadId: this.st.sid, input, approvalPolicy, approvalsReviewer, sandboxPolicy, ...(this.o.meta.effort ? { effort: this.o.meta.effort } : {}) })
  }

  protected interrupt() {
    this.x.waiting = []
    if (this.st.sid && this.st.turn) this.request('turn/interrupt', { threadId: this.st.sid, turnId: this.st.turn })
  }

  // The next turn starts with the new mode (turn/start carries it).
  protected setMode(_mode: PermissionMode) {}

  protected answer(key: string, allow: boolean, always: boolean) {
    const a = this.st.asks[key]
    if (!a) return
    delete this.st.asks[key]
    if (a.kind === 'elicit') this.respond(a.rpc, { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null })
    else this.respond(a.rpc, { decision: allow ? (always ? 'acceptForSession' : 'accept') : 'decline' })
  }
}

// The tool use id of the i-th file of a Codex file change: the first keeps the item's id.
const fileUseId = (item: string, i: number) => i ? `${item}:${i}` : item

registerDriver('codex', { args: () => ['app-server'], make: (proc: Proc, o: BridgeOpts, state?: BridgeState) => new Codex(proc, o, state) })
