// One Claude Code conversation, driven through `claude -p` in stream-JSON mode.
// That is the same headless protocol the Agent SDK speaks, run on your own
// Claude Code login: no API key involved (we strip it from the environment).
//
// The process is started lazily on the first send and kept alive between
// turns. A server restart leaves a busy process running for the next server
// (server/proc.ts); an idle one ends, and the next send resumes it with --resume.

import { stripIcons } from '../shared/lucidetext.ts'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { formatAnswer, formatArtifactNote, formatNote } from '../shared/asks.ts'
import { formatDismissed, formatDone, formatPending, itemsOf, raiseItems } from '../shared/blocks.ts'
import { formatBoardReplies } from '../shared/board.ts'
import { fromUser } from '../shared/inbox.ts'
import { formatReview } from '../shared/review.ts'
import { formatMail } from '../shared/mail.ts'
import { flagArgs } from '../shared/flags.ts'
import { cacheLeft } from '../shared/cache.ts'
import { mediaTypeOf, splitImages, withoutImages } from '../shared/images.ts'
import { splitPastes } from '../shared/pastes.ts'
import type { AgentTokens, BgTask, Block, Event, Part, PermissionMode, SessionMeta, Status, Usage } from '../shared/types.ts'
import { NO_TOKENS, addTokens, pollAgy, pollCopilot, readTurns, recordTokens, saveTurn, setLimits } from './agentusage.ts'
import { agentCost } from './agentprices.ts'
import { AUTH_ERROR, CLAUDE, childEnv } from './auth.ts'
import { entryBefore } from './history.ts'
import { Proc } from './proc.ts'
import { adoptBridge, fromClaudeArgs, spawnBridge, type BridgeState, type Channel } from './bridge.ts'
import './acp.ts'
import './codex.ts'
import type { McpCommand } from './chrome.ts'
import { claudeVersion, findBin, providers } from './providers.ts'
import { PROVIDER_NAMES, providerOf } from '../shared/providers.ts'
import { keepMediaIn } from './media.ts'
import { fileOfTool, touch } from './touched.ts'
import { addSpend, costOf } from '../shared/prices.ts'
import { countTokens, usageTokens } from './claudetokens.ts'
import { baseGap, gapOf, lastCostState, see, startGap, tokOf, totalsOf, usageOf, type Gap, type Tok } from './hiddenspend.ts'
import { spend } from './meter.ts'
import { offTranscript } from './usage.ts'
import { appendEvent, flushEvents, imageFile, keptBasePrompt, keptPrompt, knownWindow, learnModel, learnWindow, promptFile, promptHash, readEvents, setBasePrompt, writeEvents } from './store.ts'

export type Hooks = {
  meta(s: Session): void
  event(s: Session, e: Event): void
  delta(s: Session, text: string, reset: boolean): void
  truncate(s: Session, seq: number): void
  authFailed(s: Session): void
  usage(u: Usage): void
  commands(s: Session, list: SlashCommand[]): void
  mcpServers(s: Session): Record<string, unknown> | null   // MCP servers to add once the process starts
  seed(s: Session, events: Event[]): string   // what goes with the first message after a fresh start (server/fresh.ts)
}

export type SlashCommand = { name: string; description: string; argumentHint: string }

// base: your own system prompt in place of Claude Code's (server/baseprompt.ts); null: Claude Code's.
export type Launch = { args: string[]; prompt: string; base: string | null }

// A session's display name in Claude Code: "codinger-" and its Codinger id.
export const claudeName = (id: string) => `codinger-${id}`

const MAX_RESULT = 8000
// How long a finished session keeps its claude process before it sleeps.
// CODINGER_SLEEP_MS overrides it (for tests).
const IDLE_SLEEP_MS = Number(process.env.CODINGER_SLEEP_MS ?? process.env.CODINER_SLEEP_MS) || 5 * 60_000

// A message that is only a slash command goes in as one, as if typed at the claude prompt;
// nothing hidden goes with it.
export function slashCommand(parts: Part[]): string {
  const only = parts.length === 1 && parts[0].kind === 'text' && !parts[0].images?.length ? parts[0].text.trim() : ''
  return /^\/[\w:.-]+/.test(only) ? only : ''
}

export class Session {
  meta: SessionMeta
  private events: Event[] | null = null
  private proc: Channel | null = null
  private outstanding = 0        // turns sent but not yet finished
  private background = 0         // background tasks (shells, agents) the process is running
  private sleepTimer: NodeJS.Timeout | null = null
  private newStart = false       // the next message needs a new process (a new system prompt, or MCP servers): end this one when it can sleep
  private stopping = false       // we asked the process to end (sleep, close, delete)
  private interrupted = false
  private authRetry: number | null = null  // a message that failed for want of a login, to send again
  private switchRetry: number | null = null  // a message that failed because the session is another account's
  private terminalOnly = new Set(['doctor', 'color', 'focus', 'reload-plugins', 'heapdump'])
  private pending = new Map<string, { input: any; suggestions: any[] }>()
  // The prompt cache's clock starts when an API call starts, which the stream doesn't
  // say. callFrom: the last moment Claude Code got input or gave output, so the next
  // call starts after it; callStart: that moment, for the call now replying.
  private callFrom = 0
  private callStart = 0
  // turnFrom: when the turn now running started (server/mail.ts tells a sender how long it runs).
  turnFrom = 0
  get lastIo() { return this.callFrom }
  private costSeen = new Map<string, number>()  // message id → dollars counted, as its lines come in
  private tokSeen = new Map<string, AgentTokens>()  // message id → tokens counted (server/claudetokens.ts)
  // The calls that send no assistant message (a compaction's), from the totals of each result
  // (server/hiddenspend.ts). gapStart: how the process's first result starts the gap: from the
  // cost-state a resumed process starts from (read at spawn), or, for a process picked up after a
  // restart with no gap handed on ('base'), from its own total.
  private gap: Gap = { seen: {}, added: {} }
  private useSeen = new Map<string, Tok>()  // message id → tokens seen
  private gapStart: { from?: Record<string, Tok> | null } | 'base' | null = null
  private compacted = false  // a compaction since the last result
  private seqFrom = 1  // the first number for an empty transcript
  private hooks: Hooks
  private launch: () => Launch
  // The last server stopped mid-turn without handing the process on (a crash, a forced stop).
  cut = false

  constructor(meta: SessionMeta, hooks: Hooks, launch: () => Launch) {
    this.meta = meta
    this.hooks = hooks
    this.launch = launch
    // Whatever was in flight when the server last stopped is gone now, unless reattach() finds it.
    // A log that ends inside a turn (your message, or Claude's work with no result after it) is
    // cut too, when the saved status did not say so (a power loss before the save). Only recent
    // sessions: older logs can end that way from versions that did not record every result.
    const last = !meta.archived && Date.now() - meta.lastActivity < 2 * 86_400_000 ? this.getEvents().at(-1) : undefined
    // A fresh start that was writing its notes ran no turn: the conversation is as it was.
    this.cut = (meta.status === 'working' && !meta.startingFresh) || meta.status === 'permission'
      || last?.t === 'user' || last?.t === 'assistant' || last?.t === 'tool_result'
    meta.running = false
    meta.compacting = false
    meta.startingFresh = undefined
    meta.background = undefined  // reattach() takes the list back from a process that still runs
    meta.pendingPermissions = undefined  // the process that asked is gone
    if (meta.status === 'working' || meta.status === 'permission') meta.status = 'idle'
    // A status saved by an older version can disagree with what it rests on (an old reset once left 'asking' with no asks).
    if (meta.status === 'asking' && !meta.pendingAsks) meta.status = meta.unread ? 'waiting' : 'idle'
    // Saved before criticalItems existed (December 2026): find them in the log.
    if (meta.pendingCritical && !meta.criticalItems) meta.criticalItems = this.openAsks().criticalItems
    if (meta.status === 'waiting' && !meta.unread) meta.status = 'idle'
  }

  // The session runs on Claude Code (not on another agent CLI through a Bridge).
  private get claude() { return providerOf(this.meta) === 'claude' }

  // Another agent CLI's process, through its driver (server/bridge.ts). state: from a handoff.
  private bridgeOpts(): Parameters<typeof spawnBridge>[1] {
    const m = this.meta
    const id = providerOf(m)
    const bin = findBin(id)
    if (!bin) throw new Error(`${PROVIDER_NAMES[id].cli} is not installed on this machine`)
    const { args, prompt } = this.launch()
    return { meta: m, bin, prompt: fs.readFileSync(this.promptFile(prompt, true), 'utf8'), ...fromClaudeArgs(args), servers: (this.hooks.mcpServers(this) ?? {}) as Record<string, McpCommand>, env: childEnv() }
  }

  // A one-off call on this conversation through its agent CLI (server/agentcall.ts): forked, not kept,
  // in plan mode. replay: the conversation as text, for a CLI that cannot fork.
  agentCallOpts(replay: string): Parameters<typeof spawnBridge>[1] {
    const o = this.bridgeOpts()
    return { ...o, meta: { ...o.meta, permissionMode: 'plan' }, fork: { replay } }
  }

  // A rewind on Codex: the next start forks the thread through the turn of the message before this one
  // (thread/fork lastTurnId, server/codex.ts), so Codex's own history keeps the old thread. The turn
  // ids come from the bridge (agent_turn). Files Codex changed since then stay as they are.
  private rewindCodex(ev: Event[], i: number, seq: number) {
    const m = this.meta, turns = readTurns(m.id)
    // Only the turns of the same conversation: a fresh start (startFresh) began a new thread.
    const mine = ev.slice(ev.slice(0, i).findLastIndex(isFresh) + 1, i), old = conversationAt(ev, i)
    const before = mine.findLast((x) => x.t === 'user' && !!x.uuid && !!turns[x.uuid])
    if (!before && mine.some((x) => x.t === 'user')) throw new Error('Codinger has no record of Codex\'s turns before this message, so its context cannot be cut there')
    this.detach()
    if (before?.t === 'user') Object.assign(m, { ...(old ? { claudeSessionId: old } : {}), started: true, resumeAt: turns[before.uuid!] })
    else Object.assign(m, { claudeSessionId: randomUUID(), started: false, resumeAt: null })
    this.cutAt(ev, i, seq)
  }

  // Claude Code runs background work (shells, agents) that starts a turn when it ends.
  get backgroundWork() { return this.background > 0 }

  getEvents(): Event[] {
    if (!this.events) this.events = readEvents(this.meta.id)
    return this.events
  }

  private nextSeq(): number {
    const ev = this.getEvents()
    return ev.length ? ev[ev.length - 1].seq + 1 : this.seqFrom
  }

  private record<T extends Event['t']>(t: T, body: Omit<Extract<Event, { t: T }>, 'seq' | 'ts' | 't'>): Event {
    const e = { seq: this.nextSeq(), ts: Date.now(), t, ...body } as unknown as Event
    this.getEvents().push(e)
    appendEvent(this.meta.id, e)
    if (t === 'result' || t === 'user') flushEvents(this.meta.id)
    this.meta.lastActivity = e.ts
    this.hooks.event(this, e)
    return e
  }

  notice(text: string, level: 'info' | 'warn' | 'error' = 'info', extra: { task?: string; cut?: boolean; phoneAsk?: string; accountSwitch?: boolean; fresh?: { csid: string } } = {}) {
    this.record('notice', { text, level, ...extra })
  }

  private refresh() {
    const m = this.meta
    let s: Status
    // The tool calls that wait, for the blockers popup (web/src/components/Blockers.tsx).
    m.pendingPermissions = this.pending.size ? this.waitingTools() : undefined
    if (this.pending.size) s = 'permission'
    else if (this.outstanding > 0 || m.compacting || m.startingFresh) s = 'working'
    else if (m.error) s = 'error'
    else if (m.pendingAsks) s = 'asking'
    else if (m.unread) s = 'waiting'
    else s = m.started || this.getEvents().length ? 'idle' : 'new'
    m.status = s
    m.running = !!this.proc
    this.scheduleSleep()
    this.hooks.meta(this)
  }

  // A finished session ends its process after a while; the next message resumes it.
  // Never while a turn, a permission prompt, a compaction or background work is live.
  private canSleep() {
    const m = this.meta
    return !!this.proc && ['idle', 'waiting', 'asking'].includes(m.status) && !m.compacting && !this.background
  }

  private scheduleSleep() {
    if (!this.canSleep()) {
      if (this.sleepTimer) { clearTimeout(this.sleepTimer); this.sleepTimer = null }
      return
    }
    // A new system prompt waits for the process to end: end it now, so the next message starts with it.
    // Not while the agent's bridge still holds a message of yours: its turn starts next.
    if (this.newStart) { if (!this.proc?.waits) { this.newStart = false; this.stop() } return }
    if (this.sleepTimer) return
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null
      if (this.canSleep()) this.stop()
    }, IDLE_SLEEP_MS)
  }

  // ---- process ----------------------------------------------------------

  private ensureProc() {
    // A process that is on its way out (asleep, closed) takes no more input; start a new one.
    if (this.proc && !this.stopping) return
    this.stopping = false
    this.newStart = false   // this process starts with the newest prompt file
    const m = this.meta
    if (!this.claude) {
      if (!fs.existsSync(m.cwd)) throw new Error(`Directory not found: ${m.cwd}`)
      const b = spawnBridge(providerOf(m), this.bridgeOpts())
      this.proc = b
      this.listen(b)
      this.refresh()
      return
    }
    const { args, prompt, base } = this.launch()
    // Claude Code records the system prompt once for each conversation, so only a new conversation takes yours.
    if (!m.started && !m.resumeAt) setBasePrompt(m.id, base)
    const full = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio',
      // Its name among Claude Code sessions (what agents message it by) carries its Codinger id.
      '--name', claudeName(m.id),
      '--permission-mode', m.permissionMode,
      ...(m.model ? ['--model', m.model] : []),
      ...(m.effort ? ['--effort', m.effort] : []),
      ...(m.allowAccountSwitch ? ['--allow-account-switch'] : []),
      ...flagArgs(m.flags, os.homedir()),
      ...(m.resumeAt ? ['--resume', m.claudeSessionId, '--resume-session-at', m.resumeAt, '--fork-session']
        : m.started ? ['--resume', m.claudeSessionId] : ['--session-id', m.claudeSessionId]),
      ...this.baseArgs(),
      '--append-system-prompt-file', this.promptFile(prompt, true),
      ...args,
    ]
    if (!fs.existsSync(m.cwd)) throw new Error(`Directory not found: ${m.cwd}`)
    const p = Proc.spawn(CLAUDE, full, { cwd: m.cwd, env: childEnv() })
    this.proc = p
    this.gap = { seen: {}, added: {} }
    this.useSeen.clear()
    this.compacted = false
    const start: { from?: Record<string, Tok> | null } = {}
    this.gapStart = start
    void lastCostState(m.claudeSessionId).then((f) => { start.from = f }, () => { start.from = null })
    this.listen(p)
    // Ask for the command list (with descriptions) the way the Agent SDK does.
    p.write(JSON.stringify({ type: 'control_request', request_id: `init-${m.id}`, request: { subtype: 'initialize' } }) + '\n')
    // A session that started with your MCP servers off gets back the ones turned on since.
    const mcp = this.hooks.mcpServers(this)
    if (mcp && Object.keys(mcp).length) p.write(JSON.stringify({ type: 'control_request', request_id: `mcp-${randomUUID()}`, request: { subtype: 'mcp_set_servers', servers: mcp } }) + '\n')
    this.refresh()
  }

  private listen(p: Channel) {
    const m = this.meta
    p.start((line) => {
      if (this.proc !== p || !line.trim()) return // let go of by a rewind
      let msg: any
      try { msg = JSON.parse(line) } catch { return }
      try { this.handle(msg) } catch (e) { console.error(`[${m.id}] handling`, msg?.type, e) }
    }, (code, signal) => {
      if (this.proc !== p) return
      this.proc = null
      const wasBusy = this.outstanding > 0
      // claude exits with code 143 on SIGTERM, so a stop we asked for is judged by the flag.
      const expected = this.stopping
      this.stopping = false
      this.outstanding = 0
      this.background = 0
      this.meta.background = undefined
      for (const id of this.pending.keys()) this.record('permission_resolved', { requestId: id, resolution: 'cancelled' })
      this.pending.clear()
      this.meta.compacting = false
      if (expected) {
        // Asleep or closed: nothing to report.
      } else if (code && signal !== 'SIGTERM') {
        const tail = p.stderrTail().trim().split('\n').slice(-6).join('\n')
        // Since 2.1.341, claude -p will not resume a session that another account started.
        const account = this.claude && !this.meta.allowAccountSwitch && /--allow-account-switch/.test(`${tail}\n${this.meta.error ?? ''}`)
        if (account) this.switchRetry = this.getEvents().findLast((e) => e.t === 'user')?.seq ?? null
        this.meta.error = `${this.claude ? 'claude' : PROVIDER_NAMES[providerOf(this.meta)].bin} exited with code ${code}${tail ? `: ${tail}` : ''}`
        this.notice(this.meta.error, 'error', account ? { accountSwitch: true } : {})
      } else if (wasBusy) {
        this.notice(`The ${this.claude ? 'Claude' : PROVIDER_NAMES[providerOf(this.meta)].cli} process stopped before the end of its turn.`, 'warn', { cut: true })
      }
      this.hooks.delta(this, '', true)
      this.refresh()
    })
  }

  // A result's totals hold the calls that sent no assistant message (a compaction's summary): add
  // them to the spend (server/hiddenspend.ts). A compaction's go to the usage meter and ledger too,
  // which read the transcripts, where those calls are not.
  private countHidden(mu: any) {
    const m = this.meta, totals = totalsOf(mu)
    if (!Object.keys(totals).length) return
    const st = this.gapStart
    this.gapStart = null
    if (st === 'base' || (st && st.from === undefined)) { baseGap(this.gap, totals); return }
    if (st) startGap(this.gap, totals, st.from ?? null)
    const compacted = this.compacted
    this.compacted = false
    for (const [model, t] of gapOf(this.gap, totals)) {
      const u = usageOf(t), usd = costOf(u, model)
      if (usd) addSpend(m, usd)
      countTokens(m, usageTokens(u))
      if (compacted) { spend(u, model); offTranscript(m.claudeSessionId, m.cwd, u, model) }
    }
  }

  // The server is stopping: a busy process keeps running for the next server; an idle one ends.
  handoff() {
    const p = this.proc
    if (!p || this.stopping) return
    if (!this.outstanding && !this.pending.size && !this.background && !this.meta.compacting) return this.stop()
    p.handoff(this.meta.id, {
      outstanding: this.outstanding, background: this.background, tasks: this.meta.background, interrupted: this.interrupted,
      compacting: this.meta.compacting, pending: [...this.pending], callFrom: this.callFrom, callStart: this.callStart,
      gap: this.gap, compacted: this.compacted,
      gapStart: this.gapStart === null ? null : this.gapStart !== 'base' && this.gapStart.from !== undefined ? this.gapStart : 'base',
    })
    this.proc = null
  }

  // A new server: pick up the process the last one handed on, if it still runs.
  // Returns its key, or null.
  reattach(): string | null {
    const r = Proc.adopt(this.meta.id)
    if (!r) return null
    this.cut = false
    const st = r.state as { outstanding: number; background: number; tasks?: BgTask[]; interrupted: boolean; compacting: boolean; pending: [string, { input: any; suggestions: any[] }][]; callFrom: number; callStart: number; bridge?: BridgeState; gap?: Gap; gapStart?: { from?: Record<string, Tok> | null } | 'base' | null; compacted?: boolean }
    if (this.claude) this.proc = r.proc
    else {
      try { this.proc = st.bridge ? adoptBridge(providerOf(this.meta), r.proc, st.bridge, this.bridgeOpts()) : null } catch { this.proc = null }
      if (!this.proc) { r.proc.kill(); return null }
    }
    this.outstanding = st.outstanding
    this.background = st.background
    this.meta.background = st.tasks
    this.interrupted = st.interrupted
    this.pending = new Map(st.pending)
    this.callFrom = st.callFrom
    this.callStart = st.callStart
    this.meta.compacting = st.compacting
    this.gap = st.gap ?? { seen: {}, added: {} }
    this.gapStart = st.gap ? st.gapStart ?? null : 'base'
    this.compacted = !!st.compacted
    this.listen(this.proc)
    this.refresh()
    return r.proc.key
  }

  private write(obj: unknown) {
    this.ensureProc()
    this.proc!.write(JSON.stringify(obj) + '\n')
  }

  // A one-off call on this conversation that leaves it as it is (server/notes.ts):
  // the same model, system prompt and tools as the session's own process, so it
  // reads the same prompt cache; forked, and not saved. The prompt goes on stdin.
  forkCommand() {
    const m = this.meta
    if (!this.claude) throw new Error(`One-off calls need Claude Code; this session runs on ${PROVIDER_NAMES[providerOf(m)].name}`)
    const { args, prompt } = this.launch()
    return {
      cmd: CLAUDE,
      args: [
        '-p', '--output-format', 'json', '--permission-mode', m.permissionMode,
        ...(m.model ? ['--model', m.model] : []),
        ...(m.effort ? ['--effort', m.effort] : []),
        // Its flags too: the same tools, so the same prompt cache.
        ...flagArgs(m.flags, os.homedir()),
        '--resume', m.claudeSessionId, '--fork-session', '--no-session-persistence', '--max-turns', '1',
        ...this.baseArgs(),
        '--append-system-prompt-file', this.promptFile(prompt),
        ...args,
      ],
      cwd: m.cwd,
      env: childEnv(),
    }
  }

  // The MCP servers this session has on besides Codinger's, in a running process at once;
  // a process started later gets them from the mcpServers hook.
  setMcp(servers: Record<string, unknown>) {
    if (!this.proc || this.stopping) return
    // The other agent CLIs take them when they open the conversation (server/codex.ts, server/acp.ts).
    if (!this.claude) { this.newStart = true; this.scheduleSleep(); return }
    this.write({ type: 'control_request', request_id: `mcp-${randomUUID()}`, request: { subtype: 'mcp_set_servers', servers } })
  }

  // Claude caches the system prompt before the conversation, so a new prompt writes the whole
  // conversation to the cache again. A session therefore starts with the same prompt file each
  // time (store.ts keeps it), and gets the prompt Codinger builds now only after a /clear,
  // when you choose Update (renewPrompt), or at a start after the cache expired: then the
  // whole conversation goes to the cache again anyway, so a new prompt costs nothing extra.
  // The 1-hour fallback TTL counts a session with no cache record as cold only when it surely is.
  private promptFile(built: string, start = false): string {
    const kept = keptPrompt(this.meta.id)
    const left = start ? cacheLeft(this.meta, Date.now(), 3_600_000) : 0
    if (kept && !(start && (left == null || left <= 0))) return kept
    this.meta.promptBase = promptHash(built)
    this.meta.promptChanged = undefined
    return promptFile(this.meta.id, built)
  }

  private baseArgs(): string[] {
    const f = keptBasePrompt(this.meta.id)
    return f ? ['--system-prompt-file', f] : []
  }

  renewPrompt() {
    const built = this.launch().prompt
    promptFile(this.meta.id, built)
    this.meta.promptBase = promptHash(built)
    this.meta.promptChanged = undefined
    if (this.proc) { this.newStart = true; this.scheduleSleep() }
    this.hooks.meta(this)
  }

  stop() {
    if (!this.proc) return
    this.stopping = true
    this.proc.kill()
  }

  // End the process and forget it at once: whatever it still prints is ignored.
  private detach() {
    const p = this.proc
    this.proc = null
    p?.kill()
    this.stopping = false
    this.outstanding = 0
    this.background = 0
    this.meta.background = undefined
    this.interrupted = false
    this.pending.clear()
    this.meta.compacting = false
    this.hooks.delta(this, '', true)
  }

  // ---- input ------------------------------------------------------------

  // `hidden` is appended to what Claude sees but left out of the transcript
  // (the tasks that ended). `tasks`: the tasks whose end it tells of.
  // Returns the seq of the message in the transcript.
  send(parts: Part[], opts: { from?: string; hidden?: string; tasks?: string[]; via?: string } = {}): number {
    const { from, hidden, tasks, via } = opts
    const only = slashCommand(parts)
    if (only) return this.command(only, from)
    const content: any[] = []
    // Adjacent text blocks reach Claude run together, so parts share one block, a blank line apart.
    const addText = (text: string) => {
      const prev = content.at(-1)
      if (prev?.type === 'text') prev.text += `\n\n${text}`
      else content.push({ type: 'text', text })
    }
    const addImage = (url: string, mediaType: string) => {
      const file = imageFile(url)
      if (!file || !fs.existsSync(file)) return
      content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: fs.readFileSync(file).toString('base64') } })
      // Claude Code keeps its own copy in a temporary folder; this one stays, so the agent can copy it into a project.
      addText(`[Image file: ${file}]`)
    }
    for (const p of parts) {
      // A long paste goes to Claude as the text it was (a very long one is a file, shared/pastes.ts);
      // images pasted into the text go where they sit in it.
      for (const c of splitPastes(partText(p))) {
        if ('paste' in c) { if (c.paste.trim()) addText(c.paste); continue }
        for (const r of splitImages(c.text)) {
          if ('url' in r) addImage(r.url, mediaTypeOf(r.url))
          else if (r.text.trim()) addText(r.text.trim())
        }
      }
      for (const img of p.images ?? []) addImage(img.url, img.mediaType)
    }
    if (!content.length) throw new Error('Nothing to send')
    if (hidden) addText(hidden)
    const seedAt = this.seedAt()
    if (seedAt >= 0) content.unshift({ type: 'text', text: this.hooks.seed(this, this.getEvents().slice(0, seedAt)) })
    const uuid = randomUUID()
    this.callFrom = Date.now()
    this.write({ type: 'user', uuid, message: { role: 'user', content } })
    if (!this.outstanding) this.turnFrom = Date.now()
    this.outstanding++
    this.meta.unread = false
    this.meta.pendingAsks = 0
    this.meta.pendingCritical = 0
    this.meta.criticalItems = undefined
    this.meta.pendingReviews = 0
    this.meta.error = null
    const e = this.record('user', { parts, uuid, csid: this.meta.claudeSessionId, ...(from ? { from } : {}), ...(tasks?.length ? { tasks } : {}), ...(via ? { via } : {}), ...(seedAt >= 0 ? { seed: true } : {}) })
    this.refresh()
    return e.seq
  }

  // Slash commands (/compact, /context, ...) go in as plain user text.
  command(cmd: string, from?: string): number {
    const uuid = randomUUID()
    this.callFrom = Date.now()
    this.write({ type: 'user', uuid, message: { role: 'user', content: cmd } })
    if (!this.outstanding) this.turnFrom = Date.now()
    this.outstanding++
    this.meta.unread = false
    this.meta.error = null
    if (cmd.startsWith('/compact')) this.meta.compacting = true
    const e = this.record('user', { parts: [{ kind: 'text', text: cmd }], uuid, csid: this.meta.claudeSessionId, ...(from ? { from } : {}) })
    this.refresh()
    return e.seq
  }

  // Forget one of your messages and everything after it, in the transcript and
  // in Claude's context. Claude resumes from the entry before it, in a forked
  // copy of its transcript (the original stays in Claude Code's history).
  // Files Claude changed since then stay as they are.
  rewind(seq: number) {
    const ev = this.getEvents()
    const i = ev.findIndex((e) => e.seq === seq)
    const e = ev[i]
    if (e?.t !== 'user') throw new Error('That is not one of your messages')
    const m = this.meta
    if (providerOf(m) === 'codex') return this.rewindCodex(ev, i, seq)
    if (!this.claude) throw new Error(`Rewind works only in Claude Code and ChatGPT sessions for now; this one runs on ${PROVIDER_NAMES[providerOf(m)].name}`)
    const text = e.parts.map(partText).filter((t) => t.trim()).join('\n\n').trim()
    const nth = ev.slice(0, i).filter((x) => x.t === 'user' && x.parts.map(partText).filter((t) => t.trim()).join('\n\n').trim() === text).length
    // A message sent just before a fork or a /clear is filed under the old id; look in both.
    let csid = '', at: string | null | undefined
    const old = conversationAt(ev, i)
    for (const id of new Set([e.csid, old, m.claudeSessionId].filter((x): x is string => !!x))) {
      at = entryBefore(id, { uuid: e.uuid, text, nth })
      if (at !== undefined) { csid = id; break }
    }
    if (at === undefined) {
      // Claude never got it (or its transcript is gone): only the transcript here needs cutting.
      if ((m.started || old) && ev.slice(ev.slice(0, i).findLastIndex(isFresh) + 1, i).some((x) => x.t === 'user')) throw new Error('Claude Code\'s transcript has no record of that message, so its context cannot be cut there')
      at = null
    }
    this.detach()
    if (at) Object.assign(m, { claudeSessionId: csid, started: true, resumeAt: at })
    else Object.assign(m, { claudeSessionId: randomUUID(), started: false, resumeAt: null })
    this.cutAt(ev, i, seq)
  }

  // The transcript ends before event i (seq): what a rewind leaves.
  private cutAt(ev: Event[], i: number, seq: number) {
    const m = this.meta
    ev.splice(i)
    writeEvents(m.id, ev)
    m.error = null
    m.unread = false
    Object.assign(m, this.openAsks())
    const last = ev.findLast((x) => x.t === 'assistant' && x.blocks.some((b) => b.type === 'text'))
    m.lastText = last?.t === 'assistant' ? overview(last.blocks.flatMap((b) => b.type === 'text' ? [b.text] : []).join('\n')) : ''
    this.hooks.truncate(this, seq)
    this.refresh()
  }

  // Start over: a new conversation, and this transcript goes with the old one.
  // Its numbers keep counting up, so nothing still kept by number points into the new one.
  forget(note: string) {
    this.detach()
    const m = this.meta
    this.seqFrom = this.nextSeq()
    this.events = []
    writeEvents(m.id, [])
    Object.assign(m, { claudeSessionId: randomUUID(), started: false, resumeAt: null, context: { used: 0, window: m.context.window }, error: null, unread: false, pendingAsks: 0, pendingCritical: 0, criticalItems: undefined, pendingReviews: 0, lastText: '' })
    this.hooks.truncate(this, 0)
    this.notice(note)
    this.refresh()
  }

  get inTurn() { return this.outstanding > 0 || this.pending.size > 0 || this.meta.compacting }

  // The notes call of a fresh start runs, or it ended (server/fresh.ts).
  setFresh(on: boolean) {
    this.meta.startingFresh = on || undefined
    this.refresh()
  }

  // A new, empty conversation in this session (server/fresh.ts). The transcript stays, so search, the
  // older conversations' ids and their spend stay too. A rewind to a message before it goes back to
  // the conversation of that message.
  startFresh() {
    const m = this.meta, was = m.context.used, csid = m.claudeSessionId
    this.detach()
    Object.assign(m, { claudeSessionId: randomUUID(), started: false, resumeAt: null, context: { used: 0, window: m.context.window }, cache: undefined, error: null })
    // Codex reports its thread's total, and a new thread starts from zero.
    if (m.tokens) { delete m.tokens.mark; delete m.tokens.thread }
    this.notice(`Started fresh from the notes${was ? ` (the context was ${k(was)} tokens)` : ''}. Your next message takes the notes and your last messages along. The conversation above stays here and in the search, but the agent no longer has it in its context.`, 'info', { fresh: { csid } })
    this.renewPrompt()
    this.refresh()
  }

  // Where the fresh start is whose notes did not go to the agent yet; -1: none. Read from the
  // transcript, so a rewind of the first message sends the notes again.
  private seedAt(): number {
    const ev = this.getEvents(), at = ev.findLastIndex(isFresh)
    if (at < 0) return -1
    return ev.slice(at + 1).some((e) => e.t === 'user' && (e.seed || /^\/clear\b/.test(slashCommand(e.parts)))) ? -1 : at
  }

  // The login was missing or expired.
  private authError() {
    const last = this.getEvents().findLast((e) => e.t === 'user')
    if (last) this.authRetry = last.seq
    this.hooks.authFailed(this)
  }

  // Signed in again: the message that failed goes again, in its own place.
  retryAfterSignIn(extra: (parts: Part[]) => { hidden?: string; tasks?: string[] }) {
    const seq = this.authRetry
    this.authRetry = null
    this.resend(seq, extra)
  }

  // You allowed the session to go on with the account signed in now: the message that failed goes again.
  allowAccountSwitch(extra: (parts: Part[]) => { hidden?: string; tasks?: string[] }) {
    this.meta.allowAccountSwitch = true
    this.meta.error = null
    const seq = this.switchRetry
    this.switchRetry = null
    this.resend(seq, extra)
    this.refresh()
  }

  private resend(seq: number | null, extra: (parts: Part[]) => { hidden?: string; tasks?: string[] }) {
    if (seq == null) return
    const ev = this.getEvents()
    const e = ev.find((x) => x.seq === seq)
    if (e?.t !== 'user' || ev.some((x) => x.t === 'user' && x.seq > seq)) return
    try { this.rewind(seq) } catch { this.detach() }
    const opts = extra(e.parts)
    this.send(e.parts, { ...opts, ...(e.from ? { from: e.from } : {}), ...(e.tasks || opts.tasks ? { tasks: [...e.tasks ?? [], ...opts.tasks ?? []] } : {}) })
  }

  interrupt() {
    if (!this.proc) return
    this.interrupted = true
    this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
  }

  // A new thinking level for the next turn, where the agent takes one mid-chat (LIVE_EFFORT).
  setEffort(effort: string | undefined) {
    this.meta.effort = effort
    if (this.proc && !this.claude) this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'set_effort', effort } })
    this.refresh()
  }

  setPermissionMode(mode: PermissionMode) {
    this.meta.permissionMode = mode
    if (this.proc) this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'set_permission_mode', mode } })
    this.refresh()
  }

  answerPermission(requestId: string, decision: 'allow' | 'always' | 'deny', message?: string) {
    const req = this.pending.get(requestId)
    if (!req) throw new Error('That permission request is no longer pending')
    this.pending.delete(requestId)
    const response = decision === 'deny'
      ? { behavior: 'deny', message: `The user denied this.${message?.trim() ? ` Their reason: ${message.trim()}` : ''}` }
      : { behavior: 'allow', updatedInput: req.input, ...(decision === 'always' ? { updatedPermissions: req.suggestions } : {}) }
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
    this.record('permission_resolved', { requestId, resolution: decision })
    this.refresh()
  }

  markSeen() {
    if (!this.meta.unread) return
    this.meta.unread = false
    this.refresh()
  }

  markUnread() {
    if (this.meta.unread) return
    this.meta.unread = true
    this.meta.unreadAt = undefined
    this.refresh()
  }

  // ---- output -----------------------------------------------------------

  private handle(msg: any) {
    const m = this.meta
    // Claude starts a turn by itself when background work finishes.
    // A background subagent's own output (parent_tool_use_id set) is not a turn of this agent.
    if (!this.outstanding && !msg.parent_tool_use_id && (msg.type === 'stream_event' || msg.type === 'assistant')) { this.outstanding = 1; this.refresh() }
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          m.started = true
          // /clear starts a new conversation under a new id, and so does a fork after a rewind; resume that one next time.
          if (msg.session_id) { m.claudeSessionId = msg.session_id; m.resumeAt = null }
          if (Array.isArray(msg.terminal_slash_commands)) this.terminalOnly = new Set(msg.terminal_slash_commands)
          if (msg.model && msg.model !== m.model) { if (this.claude) { const asked = m.model, got = msg.model; void providers().then(() => learnModel(asked, got, claudeVersion())); m.context.window = knownWindow(msg.model) } m.model = msg.model }
          if (this.claude && msg.apiKeySource && msg.apiKeySource !== 'none') this.notice(`Claude is authenticating with ${msg.apiKeySource}, which may bill per token.`, 'warn')
          this.refresh()
        } else if (msg.subtype === 'background_tasks_changed') {
          // The full set of live tasks each time. A task that a call waits for (awaited) is not in the
          // background, and an ambient one is Claude Code's own; the page shows neither.
          const tasks: any[] = Array.isArray(msg.tasks) ? msg.tasks : []
          this.background = tasks.length
          const shown = tasks.filter((t) => t && typeof t.task_id === 'string' && !t.awaited && !t.ambient)
          m.background = shown.length ? shown.map((t): BgTask => ({
            id: t.task_id, type: String(t.task_type ?? ''), label: String(t.description ?? ''),
            ...(t.subagent_type ? { agent: String(t.subagent_type) } : {}),
            since: t.start_time ?? m.background?.find((x) => x.id === t.task_id)?.since ?? Date.now(),
          })) : undefined
          this.refresh()
        } else if (msg.subtype === 'status') {
          m.compacting = msg.status === 'compacting'
          this.refresh()
        } else if (msg.subtype === 'compact_boundary') {
          const c = msg.compact_metadata ?? {}
          if (c.post_tokens != null) m.context.used = c.post_tokens
          this.compacted = true
          this.notice(`Context compacted${c.pre_tokens ? `: ${k(c.pre_tokens)} → ${k(c.post_tokens ?? 0)}` : ''} (${c.trigger ?? 'manual'})`)
          this.refresh()
        }
        return
      case 'stream_event': {
        if (msg.parent_tool_use_id) return
        const ev = msg.event
        if (ev?.type === 'message_start') this.callStart = this.callFrom || Date.now()
        if (ev?.type === 'content_block_start' || ev?.type === 'message_start') this.hooks.delta(this, '', true)
        else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') this.hooks.delta(this, ev.delta.text, false)
        return
      }
      case 'assistant': {
        const a = msg.message ?? {}
        const synthetic = a.model === '<synthetic>'
        if (!synthetic && a.usage && this.claude) {
          // A message's blocks come as separate lines with the usage so far: count only what grew.
          // Subagents' calls count too: they are this session's spend.
          const id = a.id ?? msg.uuid, usd = costOf(a.usage, a.model ?? m.model), prev = this.costSeen.get(id) ?? 0
          if (usd > prev) {
            this.costSeen.set(id, usd); addSpend(m, usd - prev)
            const tok = usageTokens(a.usage)
            countTokens(m, tok, this.tokSeen.get(id)); this.tokSeen.set(id, tok)
            const t = tokOf(a.usage)
            see(this.gap, a.model ?? m.model ?? '', t, this.useSeen.get(id)); this.useSeen.set(id, t)
          }
        }
        if (msg.parent_tool_use_id) {
          // A subagent's own turns: too noisy for the transcript, and not this context. The files it
          // reads and changes go in the session's list of files (server/touched.ts).
          for (const b of a.content ?? []) if (b.type === 'tool_use') { const t = fileOfTool(b.name, b.input, m.cwd); if (t) touch(m.id, t.file, t.kind) }
          return
        }
        const blocks: Block[] = []
        for (const b of a.content ?? []) {
          // Images of local files in the text point at kept copies (server/media.ts).
          // <raise item="…"/>: an earlier item again, as it was.
          if (b.type === 'text') blocks.push({ type: 'text', text: raiseItems(keepMediaIn(b.text, m.cwd), (msg) => this.textOf(msg), () => this.recentTexts(), (ref) => this.raiseMisses.push(ref)) })
          else if (b.type === 'thinking' && b.thinking) blocks.push({ type: 'thinking', text: b.thinking })
          else if (b.type === 'tool_use') blocks.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input })
        }
        if (synthetic && blocks.some((b) => b.type === 'text' && AUTH_ERROR.test(b.text))) this.authError()
        if (!synthetic && a.usage) {
          const u = a.usage
          // The first call of a conversation: how big a new session starts.
          if (!m.context.used && !m.base) {
            const read = u.cache_read_input_tokens ?? 0
            m.base = { total: (u.input_tokens ?? 0) + read + (u.cache_creation_input_tokens ?? 0), read }
          }
          m.context.used = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
          // What it wrote to the cache says the TTL; a call that only read keeps the last one.
          const cc = u.cache_creation ?? {}
          const ttl = cc.ephemeral_1h_input_tokens > 0 ? 3_600_000 : cc.ephemeral_5m_input_tokens > 0 ? 300_000 : m.cache?.ttl ?? 300_000
          m.cache = { at: this.callStart || Date.now(), ttl }
        }
        this.callFrom = Date.now()
        this.hooks.delta(this, '', true)
        if (!blocks.length) return
        const plain = overview(blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n'))
        if (plain) m.lastText = plain
        this.record('assistant', { msgId: a.id ?? msg.uuid, blocks, ...(synthetic ? { synthetic } : {}) })
        return
      }
      case 'user': {
        if (msg.parent_tool_use_id) return
        const c = msg.message?.content
        if (typeof c === 'string') {
          const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(c)?.[1]?.trim()
          if (out) this.notice(out)
          return
        }
        for (const b of c ?? []) {
          if (b.type !== 'tool_result') continue
          this.callFrom = Date.now()
          const text = typeof b.content === 'string' ? b.content
            : (b.content ?? []).map((x: any) => x.type === 'text' ? x.text : `[${x.type}]`).join('\n')
          this.record('tool_result', { toolUseId: b.tool_use_id, text: text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + '\n… (truncated)' : text, isError: !!b.is_error })
        }
        return
      }
      case 'result': {
        // Antigravity and Copilot report their plan limits only when asked.
        if (providerOf(m) === 'antigravity') pollAgy(findBin('antigravity'))
        if (providerOf(m) === 'copilot') pollCopilot()
        // Messages sent mid-turn are often taken into the running turn, which then ends with one
        // result for all of them: a result means nothing is left in flight. A queued message that
        // starts a turn of its own is caught when its output arrives (top of handle).
        this.outstanding = 0
        m.compacting = false
        const mu = msg.modelUsage ?? {}
        for (const [model, u] of Object.entries(mu)) if ((u as any)?.contextWindow) learnWindow(model, (u as any).contextWindow)
        const win = (mu[m.model ?? ''] ?? Object.values(mu)[0] as any)?.contextWindow
        if (win) m.context.window = win
        if (this.claude) this.countHidden(msg.modelUsage)
        if (msg.is_error && this.interrupted) {
          msg.is_error = false
          this.notice('Interrupted.')
        } else if (msg.is_error) {
          // Claude Code can mark a finished turn as an error (for example when auto mode could not
          // check some tool calls). Then `result` is the agent's final message, which the
          // transcript already shows, and the error text is in `errors`.
          const errors = Array.isArray(msg.errors) ? msg.errors.filter((e: unknown) => typeof e === 'string' && e) : []
          m.error = String(errors.length ? errors.join('\n') : msg.result ?? msg.subtype ?? 'error').slice(0, 500)
          if (this.claude && AUTH_ERROR.test(`${m.error}\n${msg.result ?? ''}`) && this.authRetry == null) this.authError()
        }
        if (!this.outstanding) this.interrupted = false
        if (msg.num_turns > 0 || msg.is_error) {
          const end = this.record('result', { durationMs: msg.duration_ms ?? 0, isError: !!msg.is_error, ...(msg.is_error ? { text: m.error! } : {}) })
          if (!m.unread) m.unreadAt = end.seq
          m.unread = true
          Object.assign(m, this.openAsks())
        }
        this.hooks.delta(this, '', true)
        this.refresh()
        return
      }
      case 'control_response': {
        const r = msg.response
        const failed = String(r?.request_id ?? '').startsWith('mcp-') ? Object.entries(r.response?.errors ?? {}) : []
        if (failed.length) this.notice(`Could not turn on ${failed.map(([n, e]) => `${n} (${e})`).join(', ')}`, 'warn')
        if (r?.request_id === `init-${m.id}` && Array.isArray(r.response?.commands)) {
          this.hooks.commands(this, r.response.commands
            .filter((c: any) => c?.name && !this.terminalOnly.has(c.name) && !c.name.startsWith('__'))
            .map((c: any) => ({ name: c.name, description: String(c.description ?? ''), argumentHint: String(c.argumentHint ?? '') })))
        }
        return
      }
      case 'conversation_reset': {
        m.context.used = 0
        m.pendingAsks = 0
        m.pendingCritical = 0
        m.criticalItems = undefined
        m.pendingReviews = 0
        this.notice('Conversation cleared. Claude starts fresh from here.')
        // A new conversation: a new system prompt costs little now.
        this.renewPrompt()
        this.refresh()
        return
      }
      case 'control_request': {
        const r = msg.request ?? {}
        if (r.subtype === 'can_use_tool') {
          const suggestions = (r.permission_suggestions ?? []).filter((s: any) => s.type === 'addRules')
          this.pending.set(msg.request_id, { input: r.input, suggestions })
          this.record('permission', {
            requestId: msg.request_id, toolName: r.display_name ?? r.tool_name, input: r.input,
            description: r.description ?? r.decision_reason, canAlways: suggestions.length > 0,
            ...(r.tool_use_id ? { toolUseId: r.tool_use_id } : {}),
          })
          this.refresh()
        } else {
          this.write({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `Codinger does not handle ${r.subtype}` } })
        }
        return
      }
      case 'control_cancel_request': {
        if (this.pending.delete(msg.request_id)) {
          this.record('permission_resolved', { requestId: msg.request_id, resolution: 'cancelled' })
          this.refresh()
        }
        return
      }
      // From a Bridge: the context in use now, and a note for the transcript.
      case 'context': {
        m.context.used = msg.used ?? m.context.used
        if (msg.window) m.context.window = msg.window
        this.refresh()
        return
      }
      case 'codinger_notice': this.notice(String(msg.text ?? ''), 'warn'); return
      // From a Bridge: tokens the CLI used, and its account's plan limits (server/agentusage.ts).
      case 'agent_usage': {
        // A session from before Codinger counted tokens: its thread's total so far is old spend.
        const old = !m.tokens && this.getEvents().some((e) => e.t === 'result')
        const t = (m.tokens ??= { ...NO_TOKENS, since: Date.now() })
        let d: AgentTokens | null = msg.turn ?? null
        if (msg.total) {
          // Codex reports its thread's total: count what grew since the last report. Less than before: another thread (a fork).
          // A fork (a rewind) starts a thread whose total includes the turns it kept: there, the last call's own count.
          const mk = t.mark, x: AgentTokens = msg.total, forked = !!mk && !!t.thread && t.thread !== m.claudeSessionId
          const grew = !!mk && !(['input', 'read', 'output'] as const).some((k) => x[k] < mk[k])
          d = old ? null : forked ? (msg.last ? { ...msg.last, calls: 1 } : null)
            : grew ? { calls: 1, input: x.input - mk!.input, read: x.read - mk!.read, write: x.write - mk!.write, output: x.output - mk!.output, reasoning: x.reasoning - mk!.reasoning } : { ...x, calls: 1 }
          t.mark = x
          t.thread = m.claudeSessionId
        }
        if (d && (d.input || d.read || d.output)) {
          Object.assign(t, addTokens(t, d))
          // In dollars too, at API prices, when Codinger has a price for the model (server/agentprices.ts).
          const usd = agentCost(providerOf(m), msg.model ?? m.model, d)
          if (usd) addSpend(m, usd)
          recordTokens(m.id, msg.model ?? m.model, d, usd)
          this.hooks.meta(this)
        }
        return
      }
      case 'agent_limits': if (msg.limits) setLimits(providerOf(m), msg.limits); return
      // From the Codex bridge: the turn a message of yours started, for a rewind (rewindCodex).
      case 'agent_turn': if (msg.uuid && msg.turn) saveTurn(m.id, String(msg.uuid), String(msg.turn)); return
      case 'rate_limit_event': {
        const i = msg.rate_limit_info ?? {}
        const w = i.unifiedWindows ?? {}
        this.hooks.usage({ fiveHour: w.five_hour?.utilization, sevenDay: w.seven_day?.utilization, resetsAt: i.resetsAt, status: i.status, ...(i.isUsingOverage ? { overage: true } : {}) })
        return
      }
    }
  }

  // The text of a block of Claude's, by "<seq>.<block>" (the first part of an item's key).
  private textOf(msg: string): string | undefined {
    const [seq, i] = msg.split('.').map(Number)
    const e = this.getEvents().find((x) => x.t === 'assistant' && x.seq === seq)
    const b = e?.t === 'assistant' ? e.blocks[i] : undefined
    return b?.type === 'text' ? b.text : undefined
  }

  // <raise> and <close> tags in this turn that found no item: the agent hears of them when the turn ends.
  raiseMisses: string[] = []
  // The last turn came from such a note: its misses get no second note.
  raiseNoted = false

  // The note to Claude about raiseMisses, with the keys of recent items; null when there is none
  // to send. Clears the misses.
  raiseNote(): string | null {
    const miss = [...new Set(this.raiseMisses)]
    this.raiseMisses = []
    const again = this.raiseNoted
    this.raiseNoted = false
    if (!miss.length || again) return null
    this.raiseNoted = true
    const keys: string[] = []
    for (const m of this.recentTexts()) {
      for (const it of itemsOf(m.text)) keys.push(`\`${m.msg}:${it.id}\` (${it.label.slice(0, 80)})`)
      if (keys.length >= 15) break
    }
    return `[Codinger] In a recent message of yours, ${miss.map((k) => `\`${k}\``).join(', ')} found no item. The user sees "Codinger found no item" there. Use the tag again with a correct key. For a raise, you can also write the item again. The items of your recent messages, newest first:\n${keys.slice(0, 15).map((k) => `- ${k}`).join('\n') || '- (none)'}`
  }

  // Claude's text blocks, newest first, each with its "<seq>.<block>".
  private *recentTexts(): Generator<{ msg: string; text: string }> {
    const ev = this.getEvents()
    for (let j = ev.length - 1; j >= 0; j--) {
      const e = ev[j]
      if (e.t !== 'assistant' || e.synthetic) continue
      for (let i = e.blocks.length - 1; i >= 0; i--) { const b = e.blocks[i]; if (b.type === 'text') yield { msg: `${e.seq}.${i}`, text: b.text } }
    }
  }

  // Questions and items to consider in Claude's text since the user last spoke. criticalItems:
  // the items marked critical, with the key the page gives them ("<seq>.<block>:<id>").
  private openAsks(): { pendingAsks: number; pendingCritical: number; pendingReviews: number; criticalItems: SessionMeta['criticalItems'] } {
    const ev = this.getEvents()
    let n = 0, reviews = 0
    const critical: { key: string; label: string }[] = []
    for (let i = ev.length - 1; i >= 0; i--) {
      const e = ev[i]
      if (fromUser(e)) break
      if (e.t === 'assistant') e.blocks.forEach((b, j) => {
        if (b.type === 'text') for (const it of itemsOf(b.text)) {
          n++
          if (it.kind === 'consider' && it.critical) critical.push({ key: `${e.seq}.${j}:${it.id}`, label: it.label })
          if (it.kind === 'review') reviews++
        }
      })
    }
    return { pendingAsks: n, pendingCritical: critical.length, pendingReviews: reviews, criticalItems: critical.length ? critical : undefined }
  }

  // The tool calls that wait for the user's Allow or Deny, from their permission events.
  private waitingTools(): NonNullable<SessionMeta['pendingPermissions']> {
    const out: NonNullable<SessionMeta['pendingPermissions']> = []
    const ev = this.getEvents()
    for (let i = ev.length - 1; i >= 0 && out.length < this.pending.size; i--) {
      const e = ev[i]
      if (e.t !== 'permission' || !this.pending.has(e.requestId)) continue
      const input = e.input ?? {}
      const raw = typeof input.command === 'string' ? input.command : typeof input.file_path === 'string' ? input.file_path : typeof input.url === 'string' ? input.url : JSON.stringify(input, null, 2)
      out.unshift({ requestId: e.requestId, toolName: e.toolName, detail: (raw ?? '').slice(0, 2000), ...(e.description ? { description: e.description } : {}), canAlways: e.canAlways, ts: e.ts })
    }
    return out
  }

  // A plain-text rendering of the recent transcript, for read_session.
  digest(maxChars: number, turns: number): string {
    const ev = this.getEvents()
    let start = ev.length
    let seen = 0
    while (start > 0 && seen < turns) { start--; if (ev[start].t === 'user') seen++ }
    const lines: string[] = []
    for (const e of ev.slice(start)) {
      if (e.t === 'user') lines.push(`USER${e.from ? ` (via ${e.from})` : ''}: ${e.parts.map((p) => p.kind === 'note' ? formatNote(p.quote, p.text) : p.kind === 'answer' ? `[answer ${p.askKey}] ${p.choices?.join('; ') ?? ''} ${p.text}` : p.kind === 'dismiss' ? formatDismissed(p.items) : p.kind === 'pending' ? formatPending(p.items) : p.kind === 'done' ? formatDone(p.items) : partText(p)).join('\n')}`)
      else if (e.t === 'assistant') for (const b of e.blocks) {
        if (b.type === 'text') lines.push(`CLAUDE: ${b.text}`)
        else if (b.type === 'tool_use') lines.push(`  [${b.name}] ${toolSummary(b.name, b.input)}`)
      }
      else if (e.t === 'permission') lines.push(`  [waiting for permission: ${e.toolName}]`)
      else if (e.t === 'notice' && e.level !== 'info') lines.push(`  [${e.level}: ${e.text}]`)
    }
    const s = withoutImages(lines.join('\n'))
    return s.length > maxChars ? '…' + s.slice(-maxChars) : s
  }
}

const isFresh = (e: Event) => e.t === 'notice' && !!e.fresh
// The conversation that event i was in, when a fresh start came after it.
function conversationAt(ev: Event[], i: number): string | undefined {
  const e = ev.slice(i).find(isFresh)
  return e?.t === 'notice' ? e.fresh?.csid : undefined
}

// The text Claude receives for one part of a message.
export function partText(p: Part): string {
  return p.kind === 'note' ? formatNote(p.quote, p.text)
    : p.kind === 'artifact' ? formatArtifactNote(p.anchor, p.quote, p.text)
    : p.kind === 'answer' ? formatAnswer(p.askKey.split(':').pop()!, p.question, p.choices, p.text, p.draft)
    : p.kind === 'dismiss' ? formatDismissed(p.items)
    : p.kind === 'pending' ? formatPending(p.items)
    : p.kind === 'done' ? formatDone(p.items)
    : p.kind === 'review' ? formatReview(p.files, p.comments)
    : p.kind === 'mail' ? formatMail(p)
    : p.kind === 'board' ? formatBoardReplies(p.items)
    : p.text
}

// The tail of what Claude said, for overviews: questions as their text, without the markup.
function overview(text: string): string {
  return text
    .replace(/^```ask\b[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_, body: string) => `Q: ${body.split('\n')[0]}`)
    .replace(/^\s*<ask\b[^>]*>\s*\n?([^\n]*)[\s\S]*?<\/ask>\s*$/gm, (_, q: string) => `Q: ${q}`)
    .replace(/^\s*<\/?(answer|details|consider|run|review)\b[^>]*>\s*$/gm, '')
    .trim().slice(-400)
}

// The body of a push when a turn ends: the questions it left, the tool that waits for a
// permission, or the answer it gave. A phone shows about 180 characters of it, with no markdown.
export function pushBody(events: Event[], status: string): string | null {
  const from = events.findLastIndex((e) => e.t === 'user')
  const turn = events.slice(from + 1)
  if (status === 'permission') {
    const p = turn.findLast((e) => e.t === 'permission')
    if (p?.t !== 'permission') return null
    const what = toolSummary(p.toolName, p.input) || p.description || ''
    return clip(`Needs your permission: ${p.toolName}${what ? ` ${what}` : ''}`)
  }
  const texts = turn.flatMap((e) => e.t === 'assistant' ? [e.blocks.flatMap((b) => b.type === 'text' ? [b.text] : []).join('\n')] : []).filter(Boolean)
  if (status === 'asking') {
    const all = texts.join('\n')
    const items = [
      ...[...all.matchAll(/<consider\b[^>]*\btitle="([^"]*)"[^>]*\bcritical\b[^>]*>/g)].map((m) => m[1]),
      ...[...all.matchAll(/<ask\b[^>]*>\s*\n?([^\n]*)/g)].map((m) => m[1]),
    ].map(plain).filter(Boolean)
    if (!items.length) return null
    return clip(items.length === 1 ? items[0] : `${items.length} questions: ${items.join(' · ')}`)
  }
  const last = texts.findLast((t) => /<answer\b/.test(t)) ?? texts.at(-1)
  if (!last) return null
  const answer = /<answer\b[^>]*>([\s\S]*?)<\/answer>/.exec(last)?.[1]
  // With no <answer>, the first paragraph of the last message.
  return clip(plain(answer ?? last.replace(/<[^>]*>[\s\S]*?<\/[^>]*>/g, '').trim().split(/\n\s*\n/)[0] ?? '')) || null
}

const plain = (t: string) => stripIcons(t)
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/<\/?[a-z][^>]*>/g, ' ')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s*(#+|[-*+]|\d+\.)\s+/gm, '')
  .replace(/\*\*|__|`/g, '')
  .replace(/\s+/g, ' ').trim()

const clip = (t: string, n = 180) => t.length <= n ? t : `${t.slice(0, n).replace(/\s+\S*$/, '')}…`

export function toolSummary(name: string, input: any): string {
  if (!input) return ''
  const v = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt
  return typeof v === 'string' ? v.split('\n')[0].slice(0, 160) : JSON.stringify(input).slice(0, 160)
}

const k = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
