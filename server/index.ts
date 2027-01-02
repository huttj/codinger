// Codinger's server: owns the Claude Code processes, persists their transcripts,
// and serves the UI. Binds to 127.0.0.1 only and refuses cross-origin requests,
// since anything that can reach it can run Claude in your directories.
//
//   node server/index.ts          serve the built UI from dist/
//   node server/index.ts --dev    serve the UI through Vite, with hot reload

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Event, Part, PermissionMode, ServerMsg, SessionMeta, Settings, Usage } from '../shared/types.ts'
import { criticalUnanswered } from '../shared/inbox.ts'
import { execFile, spawn } from 'node:child_process'
import os from 'node:os'
import { Session, pushBody, slashCommand, toolSummary, type Hooks, type Launch, type SlashCommand } from './session.ts'
import { Proc } from './proc.ts'
import { cleanKeymap } from '../shared/keymap.ts'
import { searchFolders } from './folders.ts'
import { findHistory, importTranscript, lastCache, listDirs, listHistory } from './history.ts'
import { boardOf, boardTool, initBoards, recordReplies, syncAuto, unhandledNote } from './board.ts'
import { BOARD_GUIDE, LOOK_NOTE, SESSIONS_GUIDE, WORKER_PROMPT, boardPrompt, forAgent, lookPrompt, sessionsPrompt, workerNotesPrompt } from './prompts.ts'
import { guide } from './guides.ts'
import { deny, GUARDED_TOOLS, guardCommand, readRefusal } from './readguard.ts'
import { artifactsGuide } from './artifacts.ts'
import { claudeMdImportsAgents } from './agentsmd.ts'
import { LOOK_OPTIONS, LOOK_SLOTS, cleanLook, describeLook } from '../shared/looks.ts'
import { cleanAppearance } from '../shared/appearance.ts'
import { bumpEmoji, bumpSessionEmoji, cleanEmojiUse, isTone, setOwnTone } from '../shared/emoji.ts'
import * as meter from './meter.ts'
import * as costs from './costs.ts'
import * as usageLedger from './usage.ts'
import { conversationsOf } from './artifactcost.ts'
import { agentActivity } from './subagent.ts'
import { notesDir, notesNow, notesPath, readNotes, resumeKeepWarm, startNotes } from './notes.ts'
import { notesFile } from '../shared/notes.ts'
import { flagProblem } from '../shared/flags.ts'
import { ActionError, actionEnded, lastRun, runAction, runOf } from './actions.ts'
import { allTasks, endText, logPath, markTold, readLog, removeTask, searchLog, startTask, startTasks, statusLine, stopTask, taskOf } from './tasks.ts'
import type { Task, TaskNotify } from '../shared/types.ts'
import { picturesBy, type Artifact } from '../shared/artifacts.ts'
import { WEEK } from '../shared/prices.ts'
import { configsFor, probe, serversFor } from './mcpservers.ts'
import { answerChrome, chromePrompt, chromeServer, chromeTool, setChrome, startChrome } from './chrome.ts'
import { DEFAULT_CACHE_GUARD, cacheLeft, knownTtl } from '../shared/cache.ts'
import { BASE_PROMPT_FILE, basePrompt } from './baseprompt.ts'
import { AGENTS_FILE, agentsPrompt, readAgentsMd, writeAgentsMd } from './agentsmd.ts'
import { handleMcp, type Tool } from './mcp.ts'
import { spendSince, spendText } from './spend.ts'
import { agentLimits, agentSpendText, forgetTokens, pollCopilot, tokensSince, watchLimits } from './agentusage.ts'
import { pricesStatus, refreshPrices, startPrices } from './agentprices.ts'
import { backfillSubagentSpend } from './subspend.ts'
import { backfillClaudeTokens } from './claudetokens.ts'
import { backfillCompactSpend } from './hiddenspend.ts'
import { cancelFresh, freshDone, seedOf, startFresh } from './fresh.ts'
import { ESTIMATE_TOOLS, backfillActive, estimateTools, estimatesFound, estimatesPrompt, estimatesReply } from './estimates.ts'
import { forgetIcon, setIcon } from './icons.ts'
import { previewOf, searchTranscripts } from './search.ts'
import { picturesPrompt, readPictures } from './featurepictures.ts'
import { MAIL_TOOLS, decideStart, flushMail, mailTools, noteFrom, noteTo, readsFreely, postRemote, release, startMail, stepped, takeMail, turnEnded, userWrote, sessionKey, userEdit, userNow } from './mail.ts'
import { decideRemote, inboxList, mayWrite, startRemoteMail } from './remotemail.ts'
import { fromBody } from './mailfiles.ts'
import { AUTOPILOT_MODES, amount, nudge, startAutopilot, usedOf, verdict } from './autopilot.ts'
import { blame, initFileHistory, noteEdit, record as recordVersion, versions } from './filehistory.ts'
import { claim, refresh, toolEnded, toolStarted, whoChanged } from './changes.ts'
import { CLAUDE, authState, cancelLogin, childEnv, initAuth, needed as authNeeded, startLogin, submitCode } from './auth.ts'
import { deviceType, findDevice } from './device.ts'
import { callerOf, onSharingChange, remoteCancelLink, remoteForget, remoteHub, remoteLink, remoteName, remoteOn, remoteNotify, remoteProxy, remoteStatus, remoteUpgrade, setSharing, sharing, startRemote, APP_HEADER, appsChanged, farFetch, KEY_HEADER, onApps, TUNNEL_HEADER } from './remote.ts'
import { e2eLevel, e2ePeers, e2eState, e2eSync, goPlain, grant, guestAnswer, guestCancel, guestStart, hostAnswer, hostOpen, keepSub, removeDevice, setLevel } from './e2e.ts'
import { answerApp, archiveApp, AppError, appFail, appOf, appRequest, appStatus, appTool, doorTo, dropAsks, openApps, reopenApp, restartApp, startApp, startApps, starApp, stopApp } from './apps.ts'
import { APP_ID, APP_PATH, ARTIFACTS_DOOR, type LocalApp } from '../shared/apps.ts'
import { answerE2e, e2eNote, e2eTool, startE2eTool } from './e2etool.ts'
import { accessNote, artifactAllowed, artifactsFor, checkApi, Denied, filterMsg, filterTasks, levelIn, mustSeal, seals, sharingDeps, whoIs, type Who } from './sharing.ts'
import { startUpdates, updateModeChanged, updateNow, updatePrompt, updateStatus } from './update.ts'
import {
  DATA, appendEvent, deleteEvents, readEvents, expandHome, imageFile, knownWindow, resolveModel, aliasModels, foundModels, loadSessions, keptBasePrompt, keptPrompt, promptFile, promptHash, setBasePrompt, loadSettings, saveImage, saveSessions, saveSettings,
} from './store.ts'
import { startModelCheck } from './models.ts'
import { claudeVersion, customLogos, knownProviders, providers, removeLogos } from './providers.ts'
import { isProvider, LIVE_EFFORT, providerOf, PROVIDER_NAMES, type ProviderId } from '../shared/providers.ts'
import { mergeVersions } from '../shared/models.ts'
import { embedOf, mediaKind, mediaType } from '../shared/media.ts'
import { MEDIA_MAX, MEDIA_PART, isDocPath, keepMedia, mediaFile } from './media.ts'
import { editorsOf } from './editors.ts'
import { allowed, committedAt, diffOf, findFiles, isSecret, isText, listDir, locate, touchedBy, uncommitted } from './files.ts'
import { LESSONS, MAIN, changesOf, cleanWorkspaces, cleanWsState, latestWs, listOf, mergeWs, workspaceIn, type WsState } from '../shared/workspaces.ts'
import { WS_ICON_LIST } from '../shared/wsicons.ts'
import { ARTIFACTS, artifactWorkspaces, moveArtifactWorkspace, artifactsChanged, artifactsPrompt, checkArtifact, forgetPublish, isProtected, archiveArtifact, listArtifacts, renameArtifact, noteTool, noteVersions, needsNote, sendPictures, type PicturesWanted, protectArtifact, reportOf, setVisibility, showArtifact, starArtifact, sealArtifact, startPublish, startHost, tooBigForProlifica, typeOf, watchArtifacts, DOOR_HEADER } from './artifacts.ts'
import { connectCallback, connectUrl, disconnect as prolificaDisconnect, prolificaState } from './prolifica.ts'
import { buildShare, publishShare, unpublishShare } from './share.ts'
import { linkPreview } from './linkpreview.ts'
import { xVideo, xVideoFile } from './xvideo.ts'
import { extraPrefetchHosts, extrasInfo, setExtras } from './extras.ts'
import { PREVIEW_MODES } from '../shared/linkpreview.ts'

// A list of host names from a request: lower case, with no duplicates and nothing else in it.
const hostList = (list: unknown[]) => [...new Set(list.map((h) => String(h).trim().toLowerCase()).filter((h) => /^[a-z0-9.-]+$/.test(h)))]
import type { ShareOpts } from '../shared/share.ts'
import { hubOrigins } from '../shared/hub.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'
import { attentionStats, recordAttention } from './attention.ts'

const ROOT =path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.PORT ?? 4545)
const DEV = process.argv.includes('--dev')
// Kept across restarts: a claude process that outlives a server (server/proc.ts) still reaches Codinger's tools.
const MCP_TOKEN = (() => {
  const f = path.join(DATA, 'mcp-token')
  try { const t = fs.readFileSync(f, 'utf8').trim(); if (t) return t } catch { /* none yet */ }
  const t = randomUUID()
  fs.writeFileSync(f, t, { mode: 0o600 })
  return t
})()
const MODES: PermissionMode[] = ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']

// ---- state ----------------------------------------------------------------

const sessions = new Map<string, Session>()
let settings: Settings = loadSettings()
setExtras(settings.extras)
meter.poll()
setInterval(meter.poll, 60_000).unref()
costs.start()
usageLedger.start()
startPrices()
// Other agents' plan limits (server/agentusage.ts) go out with Claude's.
const agentsUsage = (): Usage['agents'] => agentLimits()
let usage: Usage = { ...meter.last(), rate: costs.bestRate(), noFiveHour: meter.noFiveHour(), agents: agentsUsage() }
watchLimits(() => { usage = { ...usage, agents: agentsUsage() }; broadcast({ type: 'usage', usage }) })
// The limits a session's spend counts against: its own agent's. Those have no dollar rate.
const usageFor = (m: SessionMeta): Usage => {
  const p = providerOf(m)
  if (p === 'claude') return usage
  const l = agentLimits()[p]
  return { fiveHour: l?.fiveHour, sevenDay: l?.sevenDay }
}
// Each page's socket, with who it is: this machine's own page, or a caller through web.codinger.app,
// who gets only what this machine shares with it (server/sharing.ts).
const sockets = new Map<WebSocket, Who>()
// Slash commands differ by directory (project skills), so keep each session's
// list, and the last one seen for sessions that haven't started yet.
const COMMANDS_FILE = path.join(DATA, 'commands.json')
const commands = new Map<string, SlashCommand[]>()
// Closes the terminal window (or iTerm2 session) on the tty given as $1, a moment
// after the command's shell ends. Each app gets its own AppleScript, so a Mac
// without iTerm2 still compiles the Terminal one.
const CLOSER = `#!/bin/sh
rm -f "$0"
sleep 1
case "$TERM_PROGRAM" in
iTerm.app) osascript - "$1" <<'AS'
on run argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with x in sessions of t
          if tty of x is (item 1 of argv) then close x
        end repeat
      end repeat
    end repeat
  end tell
end run
AS
;;
Apple_Terminal) osascript - "$1" <<'AS'
on run argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is (item 1 of argv) then close w
      end repeat
    end repeat
  end tell
end run
AS
;;
esac
`
// Files on their way (/api/fs/upload): tmp holds the parts that came.
const uploads = new Map<string, { dir: string; want: string; tmp: string; size: number; got: number; timer?: NodeJS.Timeout }>()
// Commands opened in Terminal from a <run> block, by token, until they report back.
const runs = new Map<string, { sid: string; log: string }>()

// Windows: a <run> command in a new PowerShell window in the session's directory.
// Windows PowerShell has no `script`, and its transcript misses what programs print,
// so when the command ends the script copies the window's text from where the
// command began. On success the window closes; on failure it stays at a prompt.
function runWindows(sid: string, cwd: string, cmd: string): string {
  const token = randomUUID().slice(0, 12)
  const file = path.join(os.tmpdir(), `codinger-${token}.ps1`)
  const log = path.join(os.tmpdir(), `codinger-${token}.log`)
  const q = (x: string) => `'${x.replace(/'/g, "''")}'`
  runs.set(token, { sid, log })
  // With a BOM, or Windows PowerShell reads the file in the ANSI code page.
  fs.writeFileSync(file, '﻿' + [
    'Remove-Item -LiteralPath $PSCommandPath -ErrorAction SilentlyContinue',
    `Set-Location -LiteralPath ${q(cwd)}`,
    `Write-Host ('$ ' + ${q(cmd)})`,
    '$codingerFrom = $Host.UI.RawUI.CursorPosition.Y',
    '$global:LASTEXITCODE = 0; $Error.Clear(); $codingerOk = $false',
    'try {', cmd, '$codingerOk = $?', '} catch { Write-Host $_ -ForegroundColor Red }',
    '$codingerCode = if ($LASTEXITCODE) { $LASTEXITCODE } elseif (-not $codingerOk -or $Error.Count) { 1 } else { 0 }',
    'try {',
    '  $ui = $Host.UI.RawUI; $to = $ui.CursorPosition.Y',
    '  $cells = $ui.GetBufferContents((New-Object System.Management.Automation.Host.Rectangle 0, ([Math]::Max($codingerFrom, $to - 200)), ($ui.BufferSize.Width - 1), $to))',
    '  $lines = for ($y = 0; $y -le $cells.GetUpperBound(0); $y++) { (-join (0..$cells.GetUpperBound(1) | ForEach-Object { $cells[$y, $_].Character })).TrimEnd() }',
    `  [IO.File]::WriteAllText(${q(log)}, ($lines -join "\`n"))`,
    '} catch { }',
    `try { Invoke-RestMethod -Method Post -TimeoutSec 5 -Uri "http://127.0.0.1:${PORT}/api/runs/${token}?code=$codingerCode" | Out-Null } catch { }`,
    'if ($codingerCode -eq 0) { Write-Host; Write-Host "Done. This window closes."; Start-Sleep 2; [Environment]::Exit(0) }',
    '',
  ].join('\r\n'))
  // `start` gives it a window of its own; -NoExit keeps that window after a failure.
  spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"start "Codinger" powershell.exe -NoExit -ExecutionPolicy Bypass -File "${file}""`],
    { cwd, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore', detached: true }).on('error', (e) => console.error('run', e.message)).unref()
  return token
}
let lastCommands: SlashCommand[] = readSafe(COMMANDS_FILE) ?? []   // Claude Code's
// Other agent CLIs' commands, by agent, for a session that has not sent its own list yet. An ACP
// agent sends its list when a session opens; Codex sends none, and its bridge maps only /compact.
const otherCommands: Partial<Record<ProviderId, SlashCommand[]>> = {
  codex: [{ name: 'compact', description: 'Summarize the conversation to free context', argumentHint: '' }],
}
// Codinger's own command, in every session (server/fresh.ts).
const FRESH: SlashCommand = { name: 'freshen', description: 'Start fresh from the notes: an empty conversation in the same session', argumentHint: '' }
const commandsFor = (m: SessionMeta) => providerOf(m) === 'claude' ? lastCommands : otherCommands[providerOf(m)] ?? []

const metas = () => [...sessions.values()].map((s) => s.meta)
// An archived session in the hello message: without the fields that only its open view uses, and
// with its spend of the last week only. Most sessions are archived, and these fields made the hello
// message 850 KB. The page asks for the rest when it opens one (GET /api/sessions/<id>).
const OPEN_ONLY = ['lastText', 'notes', 'mcp', 'claudeSessionId', 'titleBefore', 'titleUndone', 'autopilot', 'promptBase', 'promptSent', 'promptChanged', 'resumeAt', 'mailRun', 'mailFilter'] as const
function listMeta(m: SessionMeta): SessionMeta {
  if (!m.archived) return m
  const out: Partial<SessionMeta> = { ...m, slim: true }
  for (const k of OPEN_ONLY) delete out[k]
  if (m.spend?.hours) out.spend = { ...m.spend, hours: m.spend.hours.filter(([t]) => t > Date.now() - WEEK - 3_600_000) }
  return out as SessionMeta
}

// The sessions that edited a file since its last commit (or, for a file git does not have, in the
// last 14 days), with those edits: the Changes view tells by them which session wrote which line
// (web/src/components/FileView.tsx). An archived session's events are read and not kept.
async function authorsOf(abs: string): Promise<{ id: string; title: string; edits: { old?: string; new: string; ts: number }[] }[]> {
  const since = (await committedAt(abs)) ?? Date.now() - 14 * 86400_000
  const real = new Map<string, string>()
  const realOf = (p: string) => { let r = real.get(p); if (r == null) { try { r = fs.realpathSync(p) } catch { r = p }; real.set(p, r) } return r }
  const want = realOf(abs)
  const out: Awaited<ReturnType<typeof authorsOf>> = []
  for (const s of sessions.values()) {
    if (s.meta.lastActivity < since) continue
    const edits: { old?: string; new: string; ts: number }[] = []
    for (const e of s.meta.archived ? readEvents(s.meta.id) : s.getEvents()) {
      if (e.t !== 'assistant' || e.ts < since) continue
      for (const b of e.blocks) {
        if (b.type !== 'tool_use' || !/^(Write|Edit|MultiEdit)$/.test(b.name) || typeof b.input?.file_path !== 'string') continue
        if (realOf(path.resolve(s.meta.cwd, b.input.file_path)) !== want) continue
        const one = (x: any) => typeof x?.new_string === 'string' && edits.push({ old: String(x.old_string ?? ''), new: x.new_string, ts: e.ts })
        if (b.name === 'Write') { if (typeof b.input.content === 'string') edits.push({ new: b.input.content, ts: e.ts }) }
        else if (b.name === 'Edit') one(b.input)
        else for (const x of Array.isArray(b.input.edits) ? b.input.edits : []) one(x)
      }
    }
    if (edits.length) out.push({ id: s.meta.id, title: s.meta.title, edits })
  }
  return out
}
// The pages that may see the encryption settings and a pairing's code (mayE2e). The others hear only
// the level.
const e2eSockets = new Set<WebSocket>()
function broadcastE2e() {
  const full = JSON.stringify({ type: 'e2e', e2e: e2eState() } satisfies ServerMsg)
  for (const ws of e2eSockets) if (ws.readyState === ws.OPEN) ws.send(full)
}
// What changed in a list since the last call: the items whose JSON changed, the keys gone, and the
// new order if it changed. null: nothing changed.
function differ<T>(key: (x: T) => string, start: T[]) {
  let sent = new Map(start.map((x) => [key(x), JSON.stringify(x)]))
  let order = start.map(key)
  return (list: T[]) => {
    const now = new Map(list.map((x) => [key(x), JSON.stringify(x)]))
    const changed = list.filter((x) => sent.get(key(x)) !== now.get(key(x)))
    const removed = [...sent.keys()].filter((k) => !now.has(k))
    const keys = list.map(key)
    const moved = keys.length !== order.length || keys.some((k, i) => k !== order[i])
    sent = now
    order = keys
    return changed.length || removed.length || moved ? { changed, removed, ...(moved ? { order: keys } : {}) } : null
  }
}
// A list's patch to each page that sees everything, and the whole list, filtered, to a caller who
// sees only some of it (server/sharing.ts).
function broadcastPatch(patch: ServerMsg | null, full: () => ServerMsg) {
  if (!patch) return
  const p = JSON.stringify(patch)
  let f: ServerMsg | null = null
  for (const [ws, who] of sockets) {
    if (ws.readyState !== ws.OPEN) continue
    // A caller with no encrypted connection may get only the name of what is "encrypted only"
    // (server/sharing.ts), and the patch holds all of it.
    if (!who.remote || (who.access?.all && who.encrypted)) { ws.send(p); continue }
    const m = filterMsg(who, f ??= full())
    if (m) ws.send(JSON.stringify(m))
  }
}
function broadcast(msg: ServerMsg) {
  const s = JSON.stringify(msg)
  let sealed: boolean | undefined
  for (const [ws, who] of sockets) {
    if (ws.readyState !== ws.OPEN) continue
    if (!who.remote || (who.access?.all && !(who.encrypted ? false : sealed ??= mustSeal(who) || msg.type === 'artifacts'))) { ws.send(s); continue }
    const m = filterMsg(who, msg)
    if (m) ws.send(JSON.stringify(m))
  }
}
let metaTimer: NodeJS.Timeout | null = null
function metaChanged() {
  saveSessions(metas)
  if (metaTimer) return
  metaTimer = setTimeout(() => { metaTimer = null; broadcastSessions() }, 40)
}
// Pages that asked for it ({ type: 'patch' } after they connect, web/src/store.ts) get only the
// sessions that changed. The whole list was about 850 KB for 500 sessions, and it went to each
// page at each change of any session. An older page, and a caller who sees only some sessions
// (server/sharing.ts), still get the whole list.
const patchSockets = new WeakSet<WebSocket>()
let sentMetas = new Map<string, string>()   // each session's JSON, as the last broadcast had it
let sentOrder: string[] = []
function broadcastSessions() {
  const list = metas()
  const now = new Map(list.map((m) => [m.id, JSON.stringify(m)]))
  const changed = list.filter((m) => sentMetas.get(m.id) !== now.get(m.id))
  const removed = [...sentMetas.keys()].filter((id) => !now.has(id))
  const order = list.map((m) => m.id)
  const moved = order.length !== sentOrder.length || order.some((id, i) => id !== sentOrder[i])
  sentMetas = now
  sentOrder = order
  const patch = changed.length || removed.length || moved ? JSON.stringify({ type: 'sessionsPatch', changed, removed, ...(moved ? { order } : {}) } satisfies ServerMsg) : null
  let full: string | null = null
  for (const [ws, who] of sockets) {
    if (ws.readyState !== ws.OPEN) continue
    const all = !who.remote || (who.access?.all && !mustSeal(who))
    if (all && patchSockets.has(ws)) { if (patch) ws.send(patch); continue }
    if (all) { ws.send(full ??= `{"type":"sessions","sessions":[${[...now.values()].join(',')}]}`); continue }
    const m = filterMsg(who, { type: 'sessions', sessions: list })
    if (m) ws.send(JSON.stringify(m))
  }
}

// A push notification when a worker's turn ends and it waits on you: it finished and you did not
// see it, it asks you something, or it needs a permission. A page that shows the session marks it
// seen at once, so the status must hold for a moment first.
// A push about a session: with no text for browsers that it must not reach in plain form.
const notify = (n: { title: string; body: string; session: string }) => remoteNotify({ ...n, secret: sessions.get(n.session)?.meta.encryptedOnly })
const NOTIFY: Record<string, string> = { waiting: 'Finished', asking: 'Has questions for you', permission: 'Needs your permission' }
const lastStatus = new Map<string, string>()
function notifyOnChange(s: Session) {
  const m = s.meta
  const was = lastStatus.get(m.id)
  lastStatus.set(m.id, m.status)
  const status = m.status
  if (m.kind !== 'worker' || was !== 'working' || !NOTIFY[status]) return
  setTimeout(() => {
    if (m.status !== status) return
    // A page that shows the session marked the turn seen: 'asking' stays while asks are open.
    if (status !== 'permission' && !m.unread) return
    remoteNotify({ secret: m.encryptedOnly, title: m.title, body: pushBody(s.getEvents(), status) ?? NOTIFY[status], session: m.id })
  }, 2000).unref()
}

// The turn an event is in: the seq of the user message before it (artifacts keep one version for each turn).
function turnOf(events: Event[], seq: number): number | undefined {
  return events.findLast((e) => e.t === 'user' && e.seq <= seq)?.seq
}

const hooks: Hooks = {
  meta: (s) => { notifyOnChange(s); metaChanged(); boardsSoon() },
  event: (s, event) => {
    broadcast({ type: 'event', sessionId: s.meta.id, event })
    metaChanged()
    if (event.t === 'assistant') stepped(s, event.blocks.flatMap((b) => b.type === 'tool_use' ? [b.name] : []))
    if (event.t === 'assistant') for (const b of event.blocks) if (b.type === 'tool_use') toolStarted(s.meta.cwd, b.id, b.name, event.ts)
    if (event.t === 'result') setImmediate(() => { flushMail(s); flushPictures(s); taskTurn(s); autopilotTurn(s, event.isError); raiseTurn(s); turnEnded(s) })
    // A tool call that finished may have changed a tracked file: record it with this message.
    if (event.t === 'tool_result') {
      const ev = s.getEvents()
      for (let i = ev.length - 1; i >= 0 && i > ev.length - 400; i--) {
        const a = ev[i]
        const b = a.t === 'assistant' ? a.blocks.find((x) => x.type === 'tool_use' && x.id === event.toolUseId) : undefined
        if (b?.type === 'tool_use') {
          noteEdit(b.name, b.input, { kind: 'session', sid: s.meta.id, title: s.meta.title, seq: a.seq })
          toolEnded(s.meta.cwd, b.id, b.name, b.input, s.meta.id, a.ts)
          if (!event.isError && noteTool(b.name, b.input, { sid: s.meta.id, seq: a.seq, ts: event.ts, tool: b.id, ws: wsOf(s.meta), turn: turnOf(ev, a.seq) })) artifactsChanged()
          break
        }
      }
    }
  },
  delta: (s, text, reset) => broadcast({ type: 'delta', sessionId: s.meta.id, text, reset }),
  authFailed: () => authNeeded(),
  truncate: (s, seq) => { broadcast({ type: 'truncate', sessionId: s.meta.id, seq }); metaChanged() },
  usage: (u) => { meter.limit(u); costs.limit(u); usage = { ...u, rate: costs.bestRate(), noFiveHour: meter.noFiveHour(), agents: agentsUsage() }; broadcast({ type: 'usage', usage }) },
  commands: (s, list) => {
    commands.set(s.meta.id, list)
    if (providerOf(s.meta) !== 'claude') otherCommands[providerOf(s.meta)] = list
    else if (s.meta.kind === 'worker') { lastCommands = list; writeSafeQuiet(COMMANDS_FILE, JSON.stringify(list)) }
  },
  seed: (s, events) => seedOf(s.meta, events),
  mcpServers: (s) => serversOn(s.meta),
}

// The MCP servers a session has on besides Codinger's and the ones its process starts with. Claude
// Code replaces the whole list each time, so each change sends all of them.
function serversOn(m: SessionMeta): Record<string, unknown> {
  return { ...(m.mcp ? configsFor(m.cwd, m.mcp.on) : {}), ...chromeServer(m) }
}

// The system prompt Codinger builds for a session now. A session keeps the one it started
// with (Session.promptFile), so nothing here may change with the session's own state.
function promptOf(meta: SessionMeta): string {
  const provider = providerOf(meta)
  const claude = provider === 'claude'
  const cli = PROVIDER_NAMES[provider].cli
  // The guides of the sessions on another agent CLI leave out what only Claude Code has, as the prompt does.
  const g = (name: string, text: string) => claude ? guide(name, text) : guide(`${name}.${provider}`, forAgent(text, cli))
  const p = WORKER_PROMPT + sessionsPrompt(g('sessions', SESSIONS_GUIDE)) + (settings.estimates !== false ? estimatesPrompt() : '') + lookPrompt() + titlePrompt() + mcpPrompt(meta) + chromePrompt(meta)
    + artifactsPrompt(g('artifacts', artifactsGuide())) + boardPrompt(g('board', BOARD_GUIDE))
    + (settings.notes !== false ? workerNotesPrompt(notesFile(meta.id)) : '') + (claude && claudeMdImportsAgents() ? '' : agentsPrompt())
  return claude ? p : forAgent(p, cli)
}

// A session whose prompt differs from the one Codinger builds now shows a notice, with Update
// (renewPrompt) or Ignore. Sessions from before Codinger kept prompts keep theirs, with no notice.
function checkPrompts() {
  let changed = false
  for (const s of sessions.values()) {
    const m = s.meta
    if (m.archived || !keptPrompt(m.id)) continue
    const now = promptHash(promptOf(m))
    if (!m.promptBase) { m.promptBase = now; changed = true }
    const differs = now !== m.promptBase || undefined
    if (differs !== m.promptChanged) { m.promptChanged = differs; changed = true }
  }
  if (changed) metaChanged()
}

function launchFor(meta: SessionMeta): () => Launch {
  // Every session gets Codinger's tools, pre-approved, and keeps its own MCP servers too.
  return () => {
    const notes = settings.notes !== false
    // The worker writes its own notes: their folder (and its .gitignore) is there first.
    if (notes) notesDir(meta)
    return {
      args: [
        // A read of session files on disk asks Codinger first (server/readguard.ts).
        '--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: GUARDED_TOOLS, hooks: [{ type: 'command', command: guardCommand(`http://127.0.0.1:${PORT}/mcp/${MCP_TOKEN}/guard/${meta.id}`), timeout: 10 }] }] } }),
        '--mcp-config', JSON.stringify({ mcpServers: { codinger: { type: 'http', url: `http://127.0.0.1:${PORT}/mcp/${MCP_TOKEN}/look/${meta.id}` } } }),
        // Started with your MCP servers off: only Codinger's, until one is turned on (server/mcpservers.ts).
        ...(meta.mcp ? ['--strict-mcp-config'] : []),
        '--allowedTools', `mcp__codinger__set_look,mcp__codinger__send_feature_pictures,mcp__codinger__hub_encryption,mcp__codinger__use_chrome,mcp__codinger__open_app,mcp__codinger__set_title,mcp__codinger__claim_changes,mcp__codinger__start_task,mcp__codinger__stop_task,mcp__codinger__list_tasks,mcp__codinger__show_artifact,mcp__codinger__show_file,${MAIL_TOOLS.map((t) => `mcp__codinger__${t}`).join(',')},mcp__codinger__list_workspaces,mcp__codinger__create_workspace,mcp__codinger__update_workspace,mcp__codinger__move_sessions_to_workspace${settings.estimates !== false ? ESTIMATE_TOOLS.map((t) => `,mcp__codinger__${t}`).join('') : ''}${meta.mcp && settings.mcpClaude !== false ? ',mcp__codinger__use_mcp_server' : ''}`,
        // Agents ask with <ask> cards. The permission card cannot send answers to this tool, so an Allow would give the agent no answer.
        '--disallowedTools', 'AskUserQuestion',
        // Artifacts live in one folder for every session (server/artifacts.ts).
        '--add-dir', ARTIFACTS,
      ],
      prompt: promptOf(meta),
      base: settings.ownPrompt !== false && providerOf(meta) === 'claude' ? basePrompt({ cwd: meta.cwd, model: resolveModel(meta.model, claudeVersion()) ?? meta.expectedModel ?? null }) : null,
    }
  }
}

function adopt(meta: SessionMeta): Session {
  const s = new Session(meta, hooks, launchFor(meta))
  sessions.set(meta.id, s)
  return s
}

// The model a session will run before Claude Code says: what its alias (or the
// default) resolved to last time, else the model the newest session ran.
function expectModel(model: string | null | undefined): string | null {
  const known = resolveModel(model, claudeVersion())
  if (known?.includes('-')) return known
  if (model) return model
  // Claude Code sessions only: another agent's model says nothing about Claude's default.
  return [...sessions.values()].map((s) => s.meta).filter((m) => !m.provider && m.model?.includes('-')).sort((a, b) => b.createdAt - a.createdAt)[0]?.model ?? null
}

function newMeta(o: Partial<SessionMeta> & { cwd: string; title: string }): SessionMeta {
  const now = Date.now()
  // Another agent's session expects the model it names, else that agent's default; Claude's
  // guess (expectModel) is for Claude Code only.
  const other = o.provider && o.provider !== 'claude' ? knownProviders().find((p) => p.id === o.provider) : undefined
  const expected = o.provider && o.provider !== 'claude' ? o.model || other?.defaultModel || null : expectModel(o.model)
  const window = other?.models.find((x) => x.id === expected)?.context
  return {
    id: randomUUID().slice(0, 8), kind: 'worker', parentId: null, model: null, permissionMode: 'auto',
    claudeSessionId: randomUUID(), started: false, createdAt: now, lastActivity: now, status: 'new',
    running: false, unread: false, compacting: false, context: { used: 0, window: window ?? knownWindow(expected) }, pendingAsks: 0,
    lastText: '', error: null, archived: false, ...(expected ? { expectedModel: expected } : {}), ...o,
  }
}

for (const m of loadSessions()) {
  const meta = { ...newMeta(m), ...m }
  // The window used to default to 200k until a turn finished; trust what the model reports.
  if (meta.context.window === 200_000 || meta.context.used > meta.context.window) meta.context.window = Math.max(knownWindow(meta.model ?? meta.expectedModel), meta.context.used)
  // Sessions from before Codinger kept a cache record: the transcript has one.
  if (!meta.cache && meta.started && !meta.provider) meta.cache = lastCache(meta.cwd, meta.claudeSessionId) ?? undefined
  adopt(meta)
}
// Copilot reports its quota only when asked (server/agentusage.ts); its sessions' turns ask too.
if ([...sessions.values()].some((x) => providerOf(x.meta) === 'copilot')) pollCopilot()
checkPrompts()
// A Codinger update restarts the server; AGENTS.md and Settings change while it runs.
setInterval(checkPrompts, 60_000).unref()
// Costs saved before October 22, 2026 left out the subagents' calls: add them, once.
backfillSubagentSpend([...sessions.values()].map((s) => s.meta), metaChanged).catch((e) => console.error('subagent spend:', e))
backfillClaudeTokens(() => [...sessions.values()].map((s) => s.meta), metaChanged).catch((e) => console.error('claude tokens:', e))
// Compactions from before this server counted them: from now on, the sessions count them (server/hiddenspend.ts).
backfillCompactSpend([...sessions.values()].map((s) => s.meta), metaChanged, Date.now()).catch((e) => console.error('compact spend:', e))
// Auto mode became the default: move sessions still on the old defaults over, once.
if (!settings.autoModeMigrated) {
  for (const s of sessions.values()) if (s.meta.permissionMode === 'default') s.meta.permissionMode = 'auto'
  settings = { ...settings, autoModeMigrated: true }
  saveSettings(settings)
  metaChanged()
}
// Workspaces came in November 2026. On the first start every session goes to main, except those
// in ~/Desktop/Lessons: they go to a new workspace "Lessons", with the groups that have only them.
if (!settings.workspaces) {
  const lessons = path.join(os.homedir(), 'Desktop', 'Lessons')
  const inLessons = (m: SessionMeta) => m.kind === 'worker' && (m.cwd === lessons || m.cwd.startsWith(lessons + path.sep))
  const all = [...sessions.values()].map((s) => s.meta)
  const moved = all.filter(inLessons)
  for (const m of moved) m.workspace = LESSONS
  const groups = (settings.groups ?? []).map((g) => {
    const list = all.filter((m) => m.group === g.id)
    return list.length && list.every(inLessons) ? { ...g, workspace: LESSONS } : g
  })
  // A session in Lessons that was in a group of main's: no group in Lessons.
  for (const m of moved) if (m.group && !groups.some((g) => g.id === m.group && g.workspace === LESSONS)) m.group = undefined
  settings = { ...settings, groups, workspaces: cleanWorkspaces(moved.length ? [{ id: MAIN, name: 'Main' }, { id: LESSONS, name: 'Lessons' }] : []), workspacesAt: 0 }
  saveSettings(settings)
  metaChanged()
}
// The workspaces as changes (shared/workspaces.ts), made once from the list of before December 2026.
if (!settings.wsState) {
  settings = { ...settings, wsState: changesOf(settings.workspaces ?? [], settings.workspacesAt ?? 0) }
  saveSettings(settings)
}
// The workspace a session is in: its own, or main if it has none or you removed it.
const wsOf = (m: SessionMeta | undefined) => workspaceIn(m?.workspace, settings.workspaces ?? [])
artifactWorkspaces((sid) => { const m = sessions.get(sid)?.meta; return m && wsOf(m) })
// After the list changed: the sessions, groups and artifacts of a workspace that is gone go to
// the one moveTo names for it, else to main. The caller saves and broadcasts the settings.
function workspacesRemoved(moveTo: Record<string, unknown>) {
  const known = new Set((settings.workspaces ?? []).map((w) => w.id))
  const dest = (ws: string) => { const to = String(moveTo[ws] ?? ''); return known.has(to) && to !== MAIN ? to : undefined }
  let n = 0
  for (const x of sessions.values()) if (x.meta.workspace && !known.has(x.meta.workspace)) {
    const to = dest(x.meta.workspace)
    if (to) x.meta.workspace = to; else delete x.meta.workspace
    n++
  }
  if (settings.groups?.some((g) => g.workspace && !known.has(g.workspace))) settings = { ...settings, groups: settings.groups.map(({ workspace, ...g }) => {
    const to = workspace && !known.has(workspace) ? dest(workspace) : workspace
    return { ...g, ...(to ? { workspace: to } : {}) }
  }) }
  for (const [from, to] of Object.entries(moveTo)) if (!known.has(from) && known.has(String(to))) moveArtifactWorkspace(from, String(to))
  if (n) { metaChanged(); artifactsChanged() }
}
// A session into another workspace, with the sessions it started that were in its old one.
// They go in with no group there.
function toWorkspace(m: SessionMeta, ws: string) {
  const from = wsOf(m), to = workspaceIn(ws, settings.workspaces ?? [])
  const move = (x: SessionMeta) => {
    if (to === MAIN) delete x.workspace; else x.workspace = to
    x.group = undefined
    for (const c of sessions.values()) if (c.meta.parentId === x.id && wsOf(c.meta) === from) move(c.meta)
  }
  if (to !== from) { move(m); artifactsChanged() }
}
// A whole group into another workspace: it keeps its name and the order of its sessions, and
// goes last among the groups there. Its sessions (archived ones too) go with it and stay in it;
// the sessions they started that were in the old workspace and not in the group go with no group.
function groupToWorkspace(id: string, ws: string) {
  const list = settings.workspaces ?? [], groups = settings.groups ?? []
  const g = groups.find((x) => x.id === id)
  if (!g) throw new HttpError(404, 'No such group')
  const from = workspaceIn(g.workspace, list), to = workspaceIn(ws, list)
  if (to === from) return
  const members = [...sessions.values()].map((x) => x.meta).filter((m) => m.kind === 'worker' && m.group === id && wsOf(m) === from)
  for (const m of members) for (const c of sessions.values()) if (c.meta.parentId === m.id && c.meta.group !== id && wsOf(c.meta) === from) toWorkspace(c.meta, to)
  for (const m of members) if (to === MAIN) delete m.workspace; else m.workspace = to
  const { workspace: _, ...rest } = g
  const others = groups.filter((x) => x.id !== id)
  others.splice(others.map((x) => workspaceIn(x.workspace, list)).lastIndexOf(to) + 1, 0, { ...rest, ...(to !== MAIN ? { workspace: to } : {}) })
  settings = { ...settings, groups: others }
  saveSettings(settings)
  broadcast({ type: 'settings', settings })
  metaChanged()
  artifactsChanged()
}
// Changes to the workspaces, merged with what this machine has (shared/workspaces.ts). The list
// follows, and the sessions, groups and artifacts of a workspace now removed go where its removal
// says. The caller saves and broadcasts the settings.
function applyWs(change: WsState) {
  const wsState = mergeWs(settings.wsState ?? {}, change)
  settings = { ...settings, wsState, workspaces: listOf(wsState), workspacesAt: latestWs(wsState) }
  workspacesRemoved(Object.fromEntries(Object.entries(wsState).flatMap(([id, e]) => e.removed && e.moveTo ? [[id, e.moveTo]] : [])))
}
// A whole list (from an agent's workspaceTools, or a page from before December 2026), as changes at `at`.
const listAsChanges = (list: unknown, at: number, moveTo: Record<string, unknown> = {}) =>
  changesOf(cleanWorkspaces(list), at, settings.wsState, Object.fromEntries(Object.entries(moveTo).map(([k, v]) => [k, String(v)])))
// A change an agent made to the list (workspaceTools): the browser takes it to your other machines.
function saveWorkspaceList(list: unknown, moveTo: Record<string, unknown> = {}) {
  applyWs(listAsChanges(list, Date.now(), moveTo))
  saveSettings(settings)
  broadcast({ type: 'settings', settings })
}
// Busy sessions the last server handed on keep going; any other claude process it left is stopped.
Proc.sweep(new Set([...sessions.values()].map((s) => s.reattach()).filter((k): k is string => !!k)))
// The others that were mid-turn lost their turn: they go on, if you asked for that
// (once the server is up: sending needs what this file sets up further down).
setImmediate(() => { for (const s of sessions.values()) if (s.cut) resumeCut(s) })
// Why a turn stopped before its end: the computer restarted after the turn's last event (it
// started after it), or only Codinger stopped (a crash, a forced stop).
function cutCause(s: Session): string {
  const boot = Date.now() - os.uptime() * 1000
  const machine = process.platform === 'darwin' ? 'The Mac' : process.platform === 'win32' ? 'The PC' : 'The computer'
  return boot > s.meta.lastActivity ? `${machine} shut down` : 'Codinger stopped'
}
function resumeCut(s: Session) {
  s.cut = false
  const cause = cutCause(s)
  // With resumeCut on, an expired cache does not stop it: you asked for it to go on. An item marked critical does.
  if (!settings.resumeCut || s.meta.pendingCritical) {
    s.notice(`${cause} during Claude's turn, and the turn stopped here.`, 'warn', { cut: true })
    return
  }
  s.notice(`${cause} during Claude's turn. Claude goes on.`, 'warn')
  continueCut(s, cause)
}
// The message that continues a turn that stopped before its end (resumeCut, or Continue on the page).
function continueCut(s: Session, cause = 'Codinger or the Claude process stopped') {
  const text = `[Codinger] ${cause} during your last turn, and the turn stopped there. Go on from where you stopped. `
    + 'Shells and subagents that were running in that turn did not finish: start again the ones you still need.'
  s.send([{ kind: 'text', text }], { from: 'codinger', ...hiddenFor(s, []) })
}
startNotes({ sessions: () => sessions.values(), settings: () => settings, usage: () => usage, changed: metaChanged })
// Only the tasks that changed: a running task changes at each step of its progress bar.
let taskDiff: ((t: Task[]) => { changed: Task[]; removed: string[]; order?: string[] } | null) | null = null
startTasks({ changed: (tasks) => { const d = taskDiff?.(tasks); if (d) broadcastPatch({ type: 'tasksPatch', ...d }, () => ({ type: 'tasks', tasks: allTasks() })) }, ended: taskEnded })
taskDiff = differ((t: Task) => t.id, allTasks())
startModelCheck()
void providers()
initBoards({ meta: (id) => sessions.get(id)?.meta, changed: (sessionId, board) => broadcast({ type: 'board', sessionId, board }), push: (n) => void notify(n) })
// Waits for the user's permission and unanswered critical items, on the boards (server/board.ts).
function boardsAuto() {
  syncAuto([...sessions.values()].map((s) => ({
    meta: s.meta,
    waiting: () => { const p = s.getEvents().findLast((e) => e.t === 'permission'); return p?.t === 'permission' ? `${p.toolName}: ${toolSummary(p.toolName, p.input) || p.description || ''}`.slice(0, 300) : '' },
  })), (child, parent, text) => { const c = sessions.get(child), p = sessions.get(parent); if (c && p) noteFrom(p, c, text) })
}
// A declaration (hoisted): sessions that reattach at start call it before this line runs.
var autoTimer: NodeJS.Timeout | null = null
function boardsSoon() { if (!autoTimer) autoTimer = setTimeout(() => { autoTimer = null; boardsAuto() }, 500) }
setInterval(boardsAuto, 15_000).unref()
startMail({ sessions, create: createSession, workspace: (m) => { const id = wsOf(m); return { id, name: settings.workspaces?.find((w) => w.id === id)?.name ?? id } }, hidden: hiddenFor, changed: metaChanged, push: remoteNotify, cacheGuard: () => settings.cacheGuard ?? DEFAULT_CACHE_GUARD, interrupts: () => ({ on: !settings.noInterrupts, critical: !!settings.interruptCritical }) })
// Messages to and from sessions on your other machines (server/remotemail.ts).
onApps(openApps)
startApps({
  metas, meta: (id) => sessions.get(id)?.meta, ownPorts: () => [PORT, artifactsPort], frames: () => [...UI_ORIGINS, ...hubOrigins(remoteStatus().hub)],
  changed: () => { metaChanged(); appsChanged() }, push: notify, note: (id, text) => { const s = sessions.get(id); if (s) noteTo(s, text) },
  show: (sid, id) => broadcast({ type: 'preview', sessionId: sid, target: { app: id }, at: Date.now() }),
})
startE2eTool({
  meta: (id) => sessions.get(id)?.meta, artifact: (name) => listArtifacts().find((x) => x.name === name), markArtifact: (name, on) => { sealArtifact(name, on); artifactsChanged() },
  changed: metaChanged, push: notify, note: (id, text) => { const s = sessions.get(id); if (s) noteTo(s, text) },
})
startChrome({
  meta: (id) => sessions.get(id)?.meta, apply: (id) => { const s = sessions.get(id); if (s) s.setMcp(serversOn(s.meta)) },
  say: (id, text) => sessions.get(id)?.notice(text),
  changed: metaChanged, push: notify, note: (id, text) => { const s = sessions.get(id); if (s) noteTo(s, text) },
})
startRemoteMail({
  allowAll: () => settings.remoteMailAll === true,
  setAllowAll: (on: boolean) => { settings = { ...settings, remoteMailAll: on }; saveSettings(settings); broadcast({ type: 'settings', settings }) },
  changed: metaChanged, push: notify, note: noteTo,
  workspace: (m) => { const id = wsOf(m); return { id, name: settings.workspaces?.find((w) => w.id === id)?.name ?? id } },
})
// Autopilot goes on in sessions the last server left between turns (a handed-on busy one
// gets there when its turn ends).
setTimeout(() => { for (const s of sessions.values()) autopilotTurn(s, false, true) }, 3000)

function get(id: string): Session {
  const s = sessions.get(id)
  if (!s) throw new HttpError(404, `No session ${id}`)
  return s
}

function createSession(o: { cwd: string; title?: string; provider?: string | null; model?: string | null; effort?: string | null; permissionMode?: PermissionMode; flags?: string[]; parentId?: string | null; group?: string | null; workspace?: string | null; mkdir?: boolean; mcp?: string[] }): Session {
  const flags = Array.isArray(o.flags) ? o.flags.map((f) => String(f).trim()).filter(Boolean) : []
  for (const f of flags) { const p = flagProblem(f); if (p) throw new HttpError(400, p) }
  const cwd = path.resolve(expandHome(String(o.cwd ?? '').trim()))
  if (o.mkdir && !fs.existsSync(cwd)) {
    try { fs.mkdirSync(cwd, { recursive: true }) } catch (e) { throw new HttpError(400, `Can't create ${cwd}: ${(e as Error).message}`) }
  }
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new HttpError(400, `Not a directory: ${cwd}`)
  const mode = MODES.includes(o.permissionMode as PermissionMode) ? o.permissionMode! : 'auto'
  if (o.provider && !isProvider(o.provider)) throw new HttpError(400, `No agent CLI called ${o.provider}`)
  const provider = isProvider(o.provider) && o.provider !== 'claude' ? o.provider : null
  if (provider) {
    const p = knownProviders().find((x) => x.id === provider)
    if (!p?.installed) throw new HttpError(400, `${PROVIDER_NAMES[provider].cli} is not installed on this machine`)
    if (!p.runs) throw new HttpError(400, `Codinger cannot run sessions on ${PROVIDER_NAMES[provider].cli} yet`)
  }
  const group = o.group ? String(o.group) : o.parentId ? sessions.get(o.parentId)?.meta.group : undefined
  const workspace = workspaceIn(o.workspace ? String(o.workspace) : o.parentId ? sessions.get(o.parentId)?.meta.workspace : undefined, settings.workspaces ?? [])
  const s = adopt(newMeta({
    cwd, title: o.title?.trim() || path.basename(cwd), ...(provider ? { provider } : {}), model: o.model || null,
    ...(typeof o.effort === 'string' && /^[a-z]{2,12}$/.test(o.effort) ? { effort: o.effort } : {}), permissionMode: mode,
    ...(flags.length ? { flags } : {}),
    parentId: o.parentId && sessions.has(o.parentId) ? o.parentId : null,
    // Its group: the one asked for, else its parent's.
    ...(group ? { group } : {}),
    // Its workspace: the one asked for, else its parent's, else main.
    ...(workspace !== MAIN ? { workspace } : {}),
    // Only the MCP servers picked in the new session dialog. With no pick: none when you start
    // sessions with them off (that setting wins over the ones kept on for every new session),
    // else the ones kept on for every new session, or all of them if you never chose those.
    // Another agent CLI uses its own MCP settings: Codinger cannot turn your servers on or off there yet.
    ...(provider ? {} : Array.isArray(o.mcp) ? { mcp: { strict: true as const, on: [...new Set(o.mcp.map(String))] } }
      : settings.mcpStartOff !== false ? { mcp: { strict: true as const, on: [] } }
      : settings.mcpAlways ? { mcp: { strict: true as const, on: [...settings.mcpAlways] } } : {}),
  }))
  metaChanged()
  return s
}

// Pick up a session from Claude Code's own history, conversation included.
function resumeHistory(claudeId: string): Session {
  const existing = [...sessions.values()].find((s) => s.meta.claudeSessionId === claudeId)
  if (existing) { if (existing.meta.archived) { existing.meta.archived = false; metaChanged() } return existing }
  const found = findHistory(claudeId)
  if (!found) throw new HttpError(404, 'No such Claude Code session')
  const { file, item } = found
  if (!fs.existsSync(item.cwd)) throw new HttpError(400, `Its directory no longer exists: ${item.cwd}`)
  const { events, contextUsed, model } = importTranscript(file)
  const meta = newMeta({ cwd: item.cwd, title: item.title, claudeSessionId: claudeId, started: true, model, lastActivity: item.mtime })
  meta.context.used = contextUsed
  meta.context.window = Math.max(knownWindow(model), contextUsed)
  meta.cache = lastCache(item.cwd, claudeId) ?? undefined
  meta.status = 'idle'
  for (const e of events) appendEvent(meta.id, e)
  const s = adopt(meta)
  s.notice(`Picked up from Claude Code history (${plural(events.filter((e) => e.t === "user").length, "message")}). Your next message continues this conversation.`)
  if (Date.now() - item.mtime < 3 * 60_000) s.notice('This session was active in the last few minutes. If it is still open in a terminal, close it there first, or both will write to the same conversation.', 'warn')
  metaChanged()
  return s
}

// Context added to each message you send, out of the transcript: the tasks that ended.
// What goes to Claude unseen with a message. A slash command takes none, so tasks
// that ended stay unheard until a message that can carry them.
function hiddenFor(s: Session, parts: Part[]): { hidden?: string; tasks?: string[] } {
  if (slashCommand(parts)) return {}
  const out: string[] = []
  // Tasks that ended since it last heard; the message keeps their ids, to show them.
  const ended = tasksEnded(s)
  out.push(...ended.map(endText))
  // Here, not in the system prompt: a session keeps that prompt as it is (promptOf).
  if (!s.meta.look || !Object.keys(s.meta.look).length) out.push(LOOK_NOTE)
  const e2e = e2eNote(s.meta)
  if (e2e) out.push(e2e)
  const board = unhandledNote(s.meta.id)
  if (board) out.push(board)
  return out.length ? { hidden: out.join('\n\n'), ...(ended.length ? { tasks: ended.map((t) => t.id) } : {}) } : {}
}

// ---- autopilot (server/autopilot.ts) ----------------------------------------

// A turn ended (or the server started): tell Claude to go on, or end autopilot.
// It waits while a task or background work will start the next turn itself.
function autopilotTurn(s: Session, error: boolean, boot = false) {
  const ap = s.meta.autopilot
  if (!ap || ap.ended || busy(s) || s.meta.archived) return
  if (s.backgroundWork || allTasks().some((t) => t.sid === s.meta.id && !t.ended && t.notify !== 'next')) return
  // At a start, the turn before was judged by the last server.
  ap.used = usedOf(ap, s.meta, usageFor(s.meta))
  const why = boot ? (ap.used >= ap.budget ? 'the budget is spent' : null) : verdict(ap, s.meta, s.getEvents(), usageFor(s.meta), error)
  if (why) return endAutopilot(s, why)
  goOn(s)
}

function goOn(s: Session) {
  const ap = s.meta.autopilot!
  const n = nudge(ap)
  const p: Part[] = [{ kind: 'text', text: n.text }]
  const h = hiddenFor(s, p)
  s.send(p, { from: 'autopilot', ...h, hidden: [n.hidden, h.hidden].filter(Boolean).join('\n\n') })
  ap.turns++
  metaChanged()
}

function endAutopilot(s: Session, reason: string) {
  const ap = s.meta.autopilot
  if (!ap || ap.ended) return
  ap.used = usedOf(ap, s.meta, usageFor(s.meta))
  ap.ended = { reason, at: Date.now() }
  s.notice(`Autopilot ended: ${reason}. It used ${amount(ap.unit, ap.used)} of ${amount(ap.unit, ap.budget)} in ${ap.turns} ${ap.turns === 1 ? 'turn' : 'turns'}.`)
  s.markUnread()
  metaChanged()
}

// ---- tasks (server/tasks.ts) ------------------------------------------------

// The session's tasks that ended and it has not heard of, now marked heard.
function tasksEnded(s: Session): Task[] {
  const t = allTasks().filter((x) => x.sid === s.meta.id && x.ended && !x.told)
  if (t.length) markTold(t.map((x) => x.id))
  return t
}

const busy = (s: Session) => s.meta.status === 'working' || s.meta.status === 'permission'

// A task ended. The session always hears of it with its next message; "turn" and
// "interrupt" make that happen now, unless a send would write an expired cache again.
function taskEnded(t: Task) {
  // A run of an artifact page's action (server/actions.ts): the session hears of it only when the
  // data changed (a turn now), or with its next message when it failed. A run that changed nothing
  // is a note in the session, and the agent never hears of it.
  const how = t.action ? actionEnded(t) : null
  // You started this app, and you stopped it: no news for the agent.
  if (t.app && t.stopped === 'user') t.told = true
  if (how === 'quiet') t.told = true
  if (how === 'turn') t.notify = 'turn'
  const s = sessions.get(t.sid)
  if (!s) return
  if (t.action) {
    const a = t.action
    const what = t.stopped ? `was stopped by ${t.stopped === 'user' ? 'you' : 'Claude'}` : t.code !== 0 ? `failed${t.code != null ? ` with exit code ${t.code}` : ''}` : a.changed ? `changed the data${a.summary ? `: ${a.summary}` : ''}` : 'changed nothing'
    s.notice(`The page ${a.artifact} ran "${t.title}": it ${what}.`, t.code && !t.stopped ? 'warn' : 'info', { task: t.id })
  } else s.notice(`Task "${t.title}" ${t.stopped ? `was stopped by ${t.stopped === 'user' ? 'you' : 'Claude'}` : `ended${t.code != null ? ` with exit code ${t.code}` : ''}`}.`, t.code && !t.stopped ? 'warn' : 'info', { task: t.id })
  if (t.notify === 'next' || t.stopped === 'agent') return
  if (holdReasons(s).length) { s.notice(`Claude hears of it with your next message: its prompt cache has expired, so a message now would write it all again.`); return }
  if (busy(s) && t.notify === 'interrupt') s.interrupt()
  else if (busy(s)) return // taskTurn sends it when the turn ends
  sendTasks(s)
}

// A turn ended: a <raise> in it that found no item goes back to the agent, once, to fix
// (Session.raiseNote). When another message started a turn already, the note waits for its end.
function raiseTurn(s: Session) {
  if (busy(s)) return
  if (holdReasons(s).length) { s.raiseMisses = []; return }
  const text = s.raiseNote()
  if (text) s.send([{ kind: 'text', text }], { from: 'codinger', ...hiddenFor(s, []) })
}

// A turn ended: tasks that asked for a turn of their own get it.
function taskTurn(s: Session) {
  if (busy(s) || !allTasks().some((x) => x.sid === s.meta.id && x.ended && !x.told && x.notify !== 'next')) return
  if (holdReasons(s).length) return
  sendTasks(s)
}

function sendTasks(s: Session) {
  const t = tasksEnded(s)
  if (t.length) s.send([{ kind: 'text', text: t.map(endText).join('\n\n') }], { from: 'codinger', ...hiddenFor(s, []), tasks: t.map((x) => x.id) })
}

// Every Lucide icon (shared/lucide.json), read when an agent first names one.
let lucide: Record<string, unknown> | null = null
const lucideIcons = () => lucide ??= JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'lucide.json'), 'utf8'))
// Workspaces (shared/workspaces.ts), for an agent the user asks to reorganize them: list them,
// make, change and remove one, and move sessions between them. A change goes to the user's other
// machines through the browser, as the user's own changes do.
const WS_ONLY_IF_ASKED = 'Only when the user asks for it.'
function workspaceTools(id: string): Tool[] {
  const list = () => settings.workspaces ?? []
  const find = (x: unknown) => {
    const k = String(x ?? '').trim()
    const w = list().find((w) => w.id === k) ?? list().find((w) => w.name.toLowerCase() === k.toLowerCase())
    if (!w) throw new Error(`No workspace "${k}". Call list_workspaces.`)
    return w
  }
  const iconOf = (x: unknown) => {
    if (x == null || x === '') return {}
    if (!lucideIcons()[String(x)]) throw new Error(`No icon "${x}". Use the name of a Lucide icon (https://lucide.dev/icons), for example: ${WS_ICON_LIST}.`)
    return { icon: String(x) }
  }
  const worker = (x: unknown) => {
    const s = sessions.get(sessionKey(x))
    if (!s || s.meta.kind !== 'worker') throw new Error(`No session "${x}". Call list_sessions.`)
    return s
  }
  return [
    {
      name: 'list_workspaces',
      description: 'The user\'s workspaces in Codinger, in their order: id, name, icon, and how many sessions each has (active and archived). Each session, sidebar group and artifact is in one workspace; "main" is always there.',
      inputSchema: { type: 'object', properties: {} },
      run: () => list().map((w) => {
        const in_ = [...sessions.values()].filter((s) => s.meta.kind === 'worker' && wsOf(s.meta) === w.id)
        return { id: w.id, name: w.name, icon: w.icon ?? null, sessions: in_.filter((s) => !s.meta.archived).length, archived: in_.filter((s) => s.meta.archived).length, ...(wsOf(sessions.get(id)?.meta) === w.id ? { you_are_here: true } : {}) }
      }),
    },
    {
      name: 'create_workspace',
      description: `Make a workspace at the end of the list. ${WS_ONLY_IF_ASKED} icon: the name of a Lucide icon (https://lucide.dev/icons), for example one of: ${WS_ICON_LIST}.`,
      inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, icon: { type: 'string' } } },
      run: ({ name, icon }) => {
        const n = String(name ?? '').trim()
        if (!n) throw new Error('Give a name')
        const w = { id: randomUUID().slice(0, 8), name: n, ...iconOf(icon) }
        saveWorkspaceList([...list(), w])
        return `Made the workspace "${n}" (\`${w.id}\`).`
      },
    },
    {
      name: 'update_workspace',
      description: `Rename a workspace, change its icon, or move it in the list (position: 1 is the top). ${WS_ONLY_IF_ASKED}`,
      inputSchema: { type: 'object', required: ['workspace'], properties: { workspace: { type: 'string', description: 'Its id or name' }, name: { type: 'string' }, icon: { type: 'string' }, position: { type: 'number' } } },
      run: ({ workspace, name, icon, position }) => {
        const w = find(workspace)
        const next = { ...w, ...(String(name ?? '').trim() ? { name: String(name).trim() } : {}), ...iconOf(icon) }
        const rest = list().filter((x) => x.id !== w.id)
        const at = Number.isFinite(position) ? Math.max(0, Math.min(rest.length, Math.round(position) - 1)) : list().indexOf(w)
        rest.splice(at, 0, next)
        saveWorkspaceList(rest)
        return `Changed the workspace "${next.name}".`
      },
    },
    {
      name: 'remove_workspace',
      description: `Remove a workspace (not main). Its sessions, groups and artifacts go to move_to (main by default). ${WS_ONLY_IF_ASKED}`,
      inputSchema: { type: 'object', required: ['workspace'], properties: { workspace: { type: 'string', description: 'Its id or name' }, move_to: { type: 'string', description: 'The id or name of the workspace that gets its sessions' } } },
      run: ({ workspace, move_to }) => {
        const w = find(workspace)
        if (w.id === MAIN) throw new Error('"main" cannot be removed.')
        const to = move_to ? find(move_to) : list().find((x) => x.id === MAIN)!
        if (to.id === w.id) throw new Error('move_to must be another workspace.')
        saveWorkspaceList(list().filter((x) => x.id !== w.id), { [w.id]: to.id })
        return `Removed the workspace "${w.name}". Its sessions, groups and artifacts went to "${to.name}".`
      },
    },
    {
      name: 'move_sessions_to_workspace',
      description: `Move sessions (yours too) to a workspace. Each one goes in with no group there, with the sessions it started. ${WS_ONLY_IF_ASKED}`,
      inputSchema: { type: 'object', required: ['sessions', 'workspace'], properties: { sessions: { type: 'array', items: { type: 'string' }, description: 'Session ids (list_sessions)' }, workspace: { type: 'string', description: 'Its id or name' } } },
      run: ({ sessions: ids, workspace }) => {
        const w = find(workspace)
        const list_ = (Array.isArray(ids) ? ids : [ids]).map(worker)
        for (const s of list_) toWorkspace(s.meta, w.id)
        metaChanged()
        return `Moved ${list_.map((s) => `"${s.meta.title}"`).join(', ')} to "${w.name}".`
      },
    },
  ]
}

function taskTools(id: string): Tool[] {
  const mine = (tid: unknown) => { const t = taskOf(String(tid ?? '')); if (!t || t.sid !== id) throw new Error(`You have no task "${tid}". Call list_tasks.`); return t }
  return [
    {
      name: 'start_task',
      description: 'Run a long or lasting shell command (a dev server, a watcher, a long build or test run) apart from this session, with no time limit. The user can watch its log and stop it in Codinger, and it keeps running if this session stops. Returns its id and log path; read the log with your usual tools.',
      inputSchema: {
        type: 'object', required: ['title', 'command'],
        properties: {
          title: { type: 'string', description: 'A short name for the user, like "Dev server" or "Full test run"' },
          command: { type: 'string', description: process.platform !== 'win32' ? 'The shell command (run with /bin/sh -c)' : 'The shell command (run in Git Bash with sh -c; in cmd.exe if Git Bash is not installed)' },
          cwd: { type: 'string', description: "The directory to run it in; your session's by default" },
          notify: { type: 'string', enum: ['next', 'turn', 'interrupt'], description: 'How you hear that it ended. next (default): with the next message to you. turn: in a turn of your own as soon as you are between turns; use it when you wait on the result. interrupt: stop your current turn; only when its end changes what you are doing.' },
        },
      },
      run: (args) => {
        const s = get(id)
        const command = String(args?.command ?? '').trim()
        if (!command) return 'Give a command.'
        const cwd = expandHome(String(args?.cwd ?? '') || s.meta.cwd)
        if (!fs.existsSync(cwd)) return `There is no directory ${cwd}.`
        const notify = (['next', 'turn', 'interrupt'] as const).includes(args?.notify) ? args.notify as TaskNotify : 'next'
        const t = startTask(id, { title: String(args?.title ?? '').trim().slice(0, 80) || command.slice(0, 40), command, cwd, notify })
        return `Started task \`${t.id}\` (pid ${t.pid}). Log: ${logPath(t.id)}. You will hear when it ends (${notify}).`
      },
    },
    {
      name: 'stop_task',
      description: process.platform !== 'win32' ? 'Stop one of your tasks: SIGTERM to its process group, then SIGKILL after 5 seconds.' : 'Stop one of your tasks: in Git Bash, SIGTERM to its process group, then SIGKILL after 5 seconds; in cmd.exe, taskkill /T /F on its process tree.',
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      run: (args) => { const t = mine(args?.id); if (t.ended) return `It already ended.`; stopTask(t.id, 'agent'); return `Stopping task \`${t.id}\`.` },
    },
    {
      name: 'list_tasks',
      description: 'Your tasks, running and ended, with their status and log paths.',
      inputSchema: { type: 'object', properties: {} },
      run: () => { const t = allTasks().filter((x) => x.sid === id); return t.length ? t.map(statusLine).join('\n') : 'You have no tasks.' },
    },
  ]
}

// What holds a message that Codinger itself would send: a big, expired cache waits for
// you (a send would write the whole context to the cache again), and so does an item
// marked critical (nothing goes in before your next message there).
function holdReasons(s: Session): string[] {
  const guard = settings.cacheGuard ?? DEFAULT_CACHE_GUARD
  const left = cacheLeft(s.meta, Date.now(), knownTtl(metas()))
  const why: string[] = []
  if (guard && left != null && left <= 0 && s.meta.context.used >= guard) why.push('its prompt cache has expired, so a send would write its whole context to the cache again; that is the user\'s call')
  if (s.meta.pendingCritical) why.push('Claude left an item marked critical for the user, so nothing goes in before the user\'s next message there')
  return why
}

// Workers name their session after its task, and keep the name current.
// A name is a small thing of the session's own: Claude may always rename it, and
// when it renames one the user named, the user's name is kept to undo to (set_title says so).
// A function, not a const: checkPrompts runs at startup, above this line.
function titlePrompt(): string {
  return `\n\n## Your session's name\nName this session after its task with the set_title tool: 2 to 5 words, like "Login flow fix". Do it once the task is clear, and again only if the task changes a lot. Do not mention it unless the user asks.\n`
}

// A session that started with your MCP servers off is told their names, and may turn one on.
function mcpPrompt(meta: SessionMeta): string {
  if (!meta.mcp || providerOf(meta) !== 'claude') return ''
  const names = serversFor(meta.cwd).map((s) => s.name)
  const may = settings.mcpClaude !== false
  return `\n\n## MCP servers\nThis session started with the user's MCP servers off, to keep its context small.`
    + (names.length ? ` These are available: ${names.join(', ')}.` : ' Codinger does not know their names yet: call use_mcp_server with no name.')
    + ` When the task needs one, turn it on with the use_mcp_server tool${may ? '' : ', which asks the user first'}, then use its tools (they may come as deferred tools: load them with ToolSearch). Do not turn on a server the task does not need.\n`
}

function mcpTool(id: string): Tool {
  return {
    name: 'use_mcp_server',
    description: "Turn on one of the user's MCP servers (for example a claude.ai connector) in this session, when the task needs it. Its tools become available from your next step. With no name, it lists the servers.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The server name, as listed' } } },
    run: async (args) => {
      const s = get(id), m = s.meta
      if (providerOf(m) !== 'claude') return `Codinger cannot turn on MCP servers in a ${PROVIDER_NAMES[providerOf(m)].cli} session yet. It has the MCP servers in ${PROVIDER_NAMES[providerOf(m)].cli}'s own settings.`
      if (!m.mcp) return 'This session has all of the user\'s MCP servers on already.'
      const want = String(args?.name ?? '').trim().toLowerCase().replace(/^claude\.ai /, '')
      const find = () => serversFor(m.cwd).find((x) => x.name.toLowerCase().replace(/^claude\.ai /, '') === want)
      const server = want ? find() : undefined
      const list = serversFor(m.cwd).map((x) => `${x.name}${m.mcp!.on.includes(x.name) ? ' (on)' : ''}${x.status === 'needs-auth' ? ' (needs sign-in)' : ''}`).join(', ')
      // Codinger looks for servers only when the user presses Refresh: an unknown one may be new.
      const refresh = 'Codinger may not know about it yet: its MCP chip, at the top of this session, now asks the user to press Refresh. Ask them to, then try again.'
      if (!want && list) return `Servers: ${list}.`
      if (!server) {
        m.mcp.missing = want ? String(args.name) : 'a list of servers'
        metaChanged()
        return want ? `There is no server called "${args.name}" that Codinger knows (it knows: ${list || 'none'}). ${refresh}` : `Codinger knows no MCP servers yet. ${refresh}`
      }
      if (server.status === 'needs-auth') return `${server.name} needs the user to sign in first, in their claude.ai connector settings. Ask them to do that.`
      if (!m.mcp.on.includes(server.name)) m.mcp.on.push(server.name)
      s.setMcp(serversOn(m))
      metaChanged()
      return `Turned on ${server.name} (${server.tools} tools). Its tools are available from your next step.`
    },
  }
}

function titleTool(id: string): Tool {
  return {
    name: 'set_title',
    description: "Name your session in the Codinger sidebar after its task: 2 to 5 words. Call it when the task becomes clear, and again only if the task changes a lot.",
    inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    run: (args) => {
      const s = get(id)
      const t = String(args?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
      if (!t) return 'Give a title of 2 to 5 words.'
      if (t === s.meta.title) return `It is already "${t}".`
      const m = s.meta
      if (m.titleUndone && t.toLowerCase() === m.titleUndone.toLowerCase()) return `The user undid your rename to "${t}", so it stays "${m.title}". Do not propose that name again.`
      // Over a name the user gave, keep theirs to undo to.
      if (m.titleByUser && m.titleBefore == null) m.titleBefore = m.title
      m.title = t
      metaChanged()
      return m.titleBefore != null ? `Renamed to "${t}". The user had named it "${m.titleBefore}" and can undo this.` : `Renamed to "${t}".`
    },
  }
}

// Codinger names who made each uncommitted change from the times of tool calls (server/changes.ts);
// when a shell command ran while another session or the user changed the same file, the agent fixes it.
function claimTool(id: string): Tool {
  return {
    name: 'claim_changes',
    description: "Say which uncommitted changes in files are yours, when Codinger may name the wrong author for them in its Changes view: after a shell command that ran while another session or the user changed the same file, or for changes from before Codinger kept track. Lines that a shell command of yours added but that its text does not have are 'not sure', with you as the possible author: claim them if they are yours, and do not name anyone as their author (in a commit message, for example) while they are not sure. Call it before you ask for a review with a <review> tag. For each file, give the lines you changed in the file as it is now, or no lines when all its uncommitted changes are yours.",
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'object', properties: { path: { type: 'string', description: 'Relative to the session\'s directory, or absolute' }, lines: { type: 'string', description: 'Line ranges in the file as it is now, like "12-20, 31"; leave out for all' } }, required: ['path'] },
        },
      },
      required: ['files'],
    },
    run: async (args) => {
      const s = get(id)
      const files = Array.isArray(args?.files) ? args.files : []
      if (!files.length) return 'Give the files, each with a path and maybe lines.'
      const out: string[] = []
      for (const f of files) {
        const rel = String(f?.path ?? '').trim()
        if (!rel) continue
        let lines: [number, number][] | 'all' = 'all'
        if (f.lines != null && String(f.lines).trim()) {
          lines = [...String(f.lines).matchAll(/(\d+)\s*(?:-\s*(\d+))?/g)].map((m) => [Number(m[1]), Number(m[2] ?? m[1])] as [number, number])
          if (!lines.length) { out.push(`${rel}: give lines like "12-20, 31".`); continue }
        }
        const r = await claim(s.meta.cwd, path.resolve(s.meta.cwd, expandHome(rel)), s.meta.id, lines)
        out.push(typeof r === 'string' ? `${rel}: ${r}` : `${rel}: ${r} changed ${r === 1 ? 'line is' : 'lines are'} yours now.`)
      }
      return out.join('\n')
    },
  }
}

function lookTool(id: string): Tool {
  return {
    name: 'set_look',
    description: 'Choose how your critter looks in the Codinger sidebar: its colour and what it wears. Give only the slots you want to set; "none" clears one. Pick once; there is no need to call it again.',
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(LOOK_SLOTS.map((s) => [s, { type: 'string', enum: [...LOOK_OPTIONS[s], 'none'] }])),
    },
    run: (args) => {
      const s = get(id)
      const { look, rejected } = cleanLook(args ?? {}, s.meta.look ?? {})
      s.meta.look = look
      metaChanged()
      return `Saved. You look like this: ${describeLook(look) || 'plain'}.${rejected.length ? ` Not known, so left out: ${rejected.join(', ')}.` : ''}`
    },
  }
}

// ---- artifacts (server/artifacts.ts) ----

// The second server that runs artifacts: its own port, so never Codinger's origin.
const UI_ORIGINS = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]
// The hub's page (shared/hub.ts: hubOrigins) frames artifacts too, from its artifacts host (artifacts.codinger.app for web.codinger.app).
const artifactsPort = await startHost(Number(process.env.ARTIFACTS_PORT ?? PORT + 1), () => [...UI_ORIGINS, ...hubOrigins(remoteStatus().hub)],
  (headers, name) => { const a = listArtifacts().find((x) => x.name === name); return artifactAllowed(headers, a?.workspaces, a?.encryptedOnly) })
// The page needs of a publish only what it shows: not the data files, and of each earlier publish
// only its versions.
const pageArtifact = (a: Artifact): Artifact => {
  if (!a.published) return a
  const { data: _, history, ...p } = a.published
  return { ...a, published: { ...p, data: {}, ...(history ? { history: history.map(({ version, local, at }) => ({ version, local, at })) } : {}) } }
}
const pageArtifacts = () => listArtifacts().map(pageArtifact)
const artifactsMsg = (): ServerMsg => ({ type: 'artifacts', artifacts: pageArtifacts(), port: artifactsPort, prolifica: prolificaState(), dir: ARTIFACTS })
// Only the artifacts that changed: a change to one file sent the whole list (260 KB).
const artifactDiff = differ((a: Artifact) => a.name, pageArtifacts())
watchArtifacts(() => {
  const d = artifactDiff(pageArtifacts())
  broadcastPatch(d && { type: 'artifactsPatch', ...d, port: artifactsPort, prolifica: prolificaState(), dir: ARTIFACTS }, artifactsMsg)
})

// A request from another machine for a page of the artifacts server here. That server decides what the
// caller may see, by the same headers (artifactAllowed).
function artifactDoor(req: http.IncomingMessage, res: http.ServerResponse, to: string) {
  const { 'x-codinger-base': _, ...headers } = req.headers
  const r = http.request({ host: '127.0.0.1', port: artifactsPort, method: req.method, path: to || '/', headers: { ...headers, host: `127.0.0.1:${artifactsPort}`, [DOOR_HEADER]: '1' } }, (x) => {
    res.writeHead(x.statusCode ?? 502, x.headers)
    x.on('error', () => res.destroy()).pipe(res)
  })
  r.on('error', () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end('The artifacts server does not answer') })
  res.on('close', () => r.destroy())
  req.pipe(r)
}

function artifactTool(id: string): Tool {
  return {
    name: 'show_artifact',
    description: 'Show an artifact (a page in the artifacts folder) in the preview pane next to this session, and get the script errors of its load. Call it after you make or change one. Or give url to show a page that a dev server on this machine serves.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The artifact\'s folder name' }, url: { type: 'string', description: 'Instead: http://localhost:<port>/...' }, change: { type: 'string', description: 'What this version changed since the version before, in 3 to 8 words ("Adds a filter by country"). Give it each time you changed something. The version menu shows it, and it goes to Prolifica as the note of the published version.' },
      parts: { type: 'array', description: 'The parts of the page that this version changed, by their data-pid: [{"part": "legend", "what": "Lists the colors by count"}]. They go to Prolifica with a publish.', items: { type: 'object', properties: { part: { type: 'string', description: 'The data-pid of the part' }, what: { type: 'string', description: 'What changed in it, in a few words' } }, required: ['part', 'what'] } } } },
    run: async (args) => {
      const s = get(id)
      if (args?.url) {
        let u: URL
        try { u = new URL(String(args.url)) } catch { return 'Give a full address, like http://localhost:5173/.' }
        if (!/^https?:$/.test(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return 'Only pages on this machine (localhost) show in the pane.'
        broadcast({ type: 'preview', sessionId: id, target: { url: u.href }, at: Date.now() })
        return `Shown in the preview pane: ${u.href}`
      }
      const name = String(args?.name ?? '').trim()
      const bad = checkArtifact(name)
      if (bad) return bad
      // This call's place in the conversation, for its line there and the artifact's history.
      const ev = s.getEvents().findLast((e) => e.t === 'assistant' && e.blocks.some((b) => b.type === 'tool_use' && b.name.endsWith('show_artifact')))
      const call = ev?.t === 'assistant' ? ev.blocks.findLast((b) => b.type === 'tool_use' && b.name.endsWith('show_artifact')) : undefined
      const clean = (x: unknown, max: number) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
      const parts = Array.isArray(args?.parts) ? args.parts.map((p: any) => ({ part: clean(p?.part, 60), what: clean(p?.what, 600) })).filter((p: { part: string; what: string }) => p.part && p.what).slice(0, 40) : undefined
      const turn = ev ? turnOf(s.getEvents(), ev.seq) : undefined
      const v = showArtifact(name, { sid: id, seq: ev?.seq ?? 0, ts: Date.now(), show: true, ws: wsOf(sessions.get(id)?.meta), tool: call?.type === 'tool_use' ? call.id : undefined, turn }, typeof args?.change === 'string' ? args.change : undefined, parts)
      artifactsChanged()
      broadcast({ type: 'preview', sessionId: id, target: { artifact: name }, at: Date.now() })
      const big = tooBigForProlifica(name)
      return `Shown in the preview pane (http://127.0.0.1:${artifactsPort}/${name}/), version ${v}. To show this version in a message, write ![caption](artifact:${name}@${v}) on a line of its own. ${await reportOf(name)}${needsNote(name, v, id, turn) ? `\n\nVersion ${v} does not say what it changed. Call show_artifact again with change (and parts, when the page has data-pid names).` : ''}${isProtected(name) ? '\n\nIt is protected: the user locked it because it holds private data, and it cannot be published to Prolifica.' : big ? `\n\nIt cannot be published to Prolifica yet: ${big}` : ''}`
    },
  }
}

// ---- pictures of what a published version changed (server/featurepictures.ts) ----

// Ask the session that made the artifact for them, or a new one (fresh) when the user chose that in
// the Publish menu: it asks when the old one is archived, or its cache expired. The old one reads the request at once,
// in its turn too when its agent can. Not with an item marked critical open, or during a fresh
// start: then the request waits, and goes in when the next turn ends (flushPictures).
function askPictures(w: PicturesWanted, fresh: boolean): string | undefined {
  const a = listArtifacts().find((x) => x.name === w.name)
  const m = a && picturesBy(a, (sid) => sessions.get(sid)?.meta)
  const s = fresh ? createSession({ cwd: path.join(ARTIFACTS, w.name), title: `Screenshots of ${w.title}`.slice(0, 80), workspace: m?.workspace ?? a?.workspaces?.[0] }) : m && sessions.get(m.id)
  if (!s) return undefined
  s.meta.archived = false
  s.meta.pictures = [...(s.meta.pictures ?? []), picturesPrompt(w, `http://127.0.0.1:${artifactsPort}`)]
  metaChanged()
  flushPictures(s)
  return s.meta.id
}

function flushPictures(s: Session) {
  const m = s.meta
  if (!m.pictures?.length || m.pendingCritical || m.startingFresh || (busy(s) && providerOf(m) !== 'claude')) return
  const text = m.pictures.join('\n\n')
  m.pictures = undefined
  s.send([{ kind: 'text', text }], { from: 'codinger', ...hiddenFor(s, []) })
}

function picturesTool(id: string): Tool {
  return {
    name: 'send_feature_pictures',
    description: 'Send pictures of the parts that a published artifact version changed to Prolifica, for its family graph. Only after Codinger asked you for them: the user chooses it when they publish. Look at each picture first.',
    inputSchema: {
      type: 'object', required: ['name', 'v', 'pictures'],
      properties: {
        name: { type: 'string', description: 'The artifact\'s folder name' },
        v: { type: 'number', description: 'The artifact\'s version here that went up' },
        pictures: { type: 'array', items: { type: 'object', required: ['part'], properties: {
          part: { type: 'string', description: 'The data-pid of the part' },
          light: { type: 'string', description: 'Path of the picture in light mode: PNG, JPEG or WebP, at most 1 MB' },
          dark: { type: 'string', description: 'The same in dark mode' },
          what: { type: 'string', description: 'What changed in it, in a few words. Needed only when the version does not name the part yet' },
        } } },
      },
    },
    run: async (args) => {
      try {
        const sent = await sendPictures(String(args?.name ?? '').trim(), Number(args?.v), readPictures(args?.pictures, get(id).meta.cwd))
        return `Prolifica has the pictures now: ${sent.join(', ')}.`
      } catch (e) { return `Not all pictures were sent: ${(e as Error).message}` }
    },
  }
}

// ---- what a session spent, for its own estimates (server/spend.ts) ----

function spendTool(id: string): Tool {
  return {
    name: 'read_spend',
    description: 'What this session has spent: API calls, tokens, dollars at API prices, and the share of the plan\'s usage limits. Call it before a piece of work and keep the "now" it returns; call it after with since set to that number, to report what the work took next to your estimate.',
    inputSchema: { type: 'object', properties: { since: { type: 'number', description: 'The "now" from an earlier call (ms since 1970). Leave out for the whole conversation.' } } },
    run: async (args) => {
      const s = get(id), now = Date.now()
      const since = Number(args?.since) || undefined
      const found = settings.estimates !== false ? `\n\n${estimatesFound()}` : ''
      const p = providerOf(s.meta)
      if (p !== 'claude') return agentSpendText(tokensSince(s.meta.id, since), { id: p, cli: PROVIDER_NAMES[p].cli, plan: PROVIDER_NAMES[p].name, since, now }) + found
      if (!s.meta.claudeSessionId) return `This session has made no API calls yet.${found}`
      return spendText(await spendSince(conversationsOf(s.meta), since), { since, now, usage }) + found
    },
  }
}

// ---- files an agent shows the user (shared/media.ts) ----

function fileTool(id: string): Tool {
  return {
    name: 'show_file',
    description: 'Show the user a file or a web address in the conversation: an image (a screenshot), a video, audio, a PDF, a web page, or any other file to open or download. A file on this machine is copied when you call this, so it still shows after you change or delete it.',
    inputSchema: {
      type: 'object', required: ['path'],
      properties: {
        path: { type: 'string', description: 'A file path (absolute, or relative to your working directory) or an http(s) address' },
        caption: { type: 'string', description: 'A short line shown with it' },
      },
    },
    run: async (args) => {
      const s = get(id)
      const p = String(args?.path ?? '').trim()
      if (!p) return 'Give the path of a file, or an http(s) address.'
      if (/^[a-z][\w+.-]*:/i.test(p) && !/^[a-z]:[\\/]/i.test(p)) {
        let u: URL
        try { u = new URL(p) } catch { return 'That is not a full address.' }
        if (!/^https?:$/.test(u.protocol)) return 'Only http(s) addresses and files on this machine can be shown.'
        const kind = embedOf(u.href) ? 'video' : mediaKind(u.pathname)
        return `Shown to the user in the conversation: ${u.href} (${kind === 'file' ? 'as a link' : kind}).`
      }
      const file = path.resolve(s.meta.cwd, expandHome(p))
      let st: fs.Stats
      try { st = await fs.promises.stat(file) } catch { return `There is no file ${file}.` }
      if (!st.isFile()) return `${file} is not a file.`
      // A markdown file is not copied: the page opens the file itself as a document in the Files tab,
      // where the user can comment on it (web/src/components/MdDoc.tsx).
      if (isDocPath(file)) {
        broadcast({ type: 'showDoc', sessionId: id, path: file, at: Date.now() })
        return `Shown to the user as a document in the Files tab: ${file}. The chat shows a card that opens it: do not put it in your message again.\ndoc: ${file}`
      }
      if (st.size > MEDIA_MAX) return `${file} is ${Math.round(st.size / 1048576)} MB: the limit is ${MEDIA_MAX / 1048576} MB. Make a smaller copy and show that.`
      const url = keepMedia(file, st)
      await mediaFile(url)
      const size = st.size < 1048576 ? `${Math.max(1, Math.round(st.size / 1024))} KB` : `${(st.size / 1048576).toFixed(1)} MB`
      return `Shown to the user in the conversation: ${file} (${mediaKind(file)}, ${size}).\nurl: ${url}`
    },
  }
}

// ---- http -----------------------------------------------------------------------

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`])
const localHost = (req: http.IncomingMessage) => LOCAL_HOSTS.has(req.headers.host ?? '')
const localOrigin = (req: http.IncomingMessage) => {
  const o = req.headers.origin
  if (!o) return true
  try { return LOCAL_HOSTS.has(new URL(o).host) } catch { return false }
}

async function bytes(req: http.IncomingMessage): Promise<Buffer> {
  const all: Buffer[] = []
  let n = 0
  for await (const c of req) { n += c.length; if (n > 200_000_000) throw new HttpError(413, 'Too large'); all.push(c) }
  return Buffer.concat(all)
}
async function json(req: http.IncomingMessage): Promise<any> {
  let s = ''
  for await (const c of req) { s += c; if (s.length > 40_000_000) throw new HttpError(413, 'Too large') }
  return s ? JSON.parse(s) : {}
}

// A command line as its words, as a shell splits it, with '…' and "…" quotes (no variables or escapes).
function splitArgs(line: string): string[] {
  const out: string[] = []
  let cur = '', quote = '', word = false
  for (const ch of line) {
    if (quote) { if (ch === quote) quote = ''; else cur += ch }
    else if (ch === '"' || ch === "'") { quote = ch; word = true }
    else if (/\s/.test(ch)) { if (word || cur) out.push(cur); cur = ''; word = false }
    else cur += ch
  }
  if (word || cur) out.push(cur)
  return out
}

// Claude Code's /context for a new worker session in `cwd`, with a worker's own
// arguments (system prompt, Codinger's tools), so it counts what Codinger adds too.
// It makes no API call: Claude Code estimates the sizes itself. Kept 10 minutes.
const contexts = new Map<string, { at: number; text: string }>()
function startContext(cwd: string, fresh: boolean): Promise<string> {
  const hit = contexts.get(cwd)
  if (hit && !fresh && Date.now() - hit.at < 600_000) return Promise.resolve(hit.text)
  const meta = newMeta({ cwd, title: 'context' })
  const { args, prompt, base } = launchFor(meta)()
  const file = promptFile(meta.id, prompt)
  setBasePrompt(meta.id, base)
  const own = keptBasePrompt(meta.id)
  return new Promise((resolve, reject) => {
    execFile(CLAUDE, ['-p', '--output-format', 'json', '--no-session-persistence', ...(own ? ['--system-prompt-file', own] : []), '--append-system-prompt-file', file, ...args, '--', '/context'],
      { cwd, env: childEnv(), timeout: 120_000, windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => {
        fs.rm(file, { force: true }, () => {})
        setBasePrompt(meta.id, null)
        let text = ''
        try { text = String(JSON.parse(out).result ?? '') } catch { /* reported below */ }
        if (!text) return reject(new Error(err?.message ?? 'Claude Code gave no answer'))
        contexts.set(cwd, { at: Date.now(), text })
        resolve(text)
      })
  })
}

// Where the newest n events start: earlier when the user's last message, or the one before the first
// result they have not seen (unreadAt), is earlier, but at most 4n events from the end.
function tailStart(ev: Event[], n: number, unreadAt?: number): number {
  const own = ev.findLastIndex((e) => e.t === 'user' && !e.from && (unreadAt == null || e.seq < unreadAt))
  const at = Math.min(ev.length - n, own < 0 ? Infinity : own)
  return Math.max(0, at, ev.length - 4 * n)
}

// From a query (strings) or a body: messages and one line for each tool call, unless asked for more.
const shareOpts = (o: Record<string, unknown>): ShareOpts => ({
  tools: o.tools === 'full' ? 'full' : 'line',
  thinking: o.thinking === true || o.thinking === '1',
  redact: o.redact !== false && o.redact !== '0',
})

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

// Who may see and change the encryption settings (server/e2e.ts): a page on this machine, or a paired
// browser or machine through its encrypted connection, when it may manage this machine. Never a caller
// that only the hub vouches for.
function mayE2e(headers: http.IncomingHttpHeaders, who = whoIs(headers)): boolean {
  if (!who.remote) return true
  return !!headers[TUNNEL_HEADER] && !!who.access && (who.access.all || who.access.manage)
}
// An open app of a session, for its status and its start: an "encrypted only" one only when the app itself
// would answer this caller too.
function appFor(m: SessionMeta, id: string, who: Who, state: LocalApp['state'] = 'open'): LocalApp {
  const app = m.apps?.find((x) => x.id === id)
  if (!app || app.state !== state) throw new HttpError(404, state === 'open' ? 'This app is not open.' : 'This app is not closed.')
  if (who.remote && !who.encrypted && (app.encryptedOnly || m.encryptedOnly)) throw new HttpError(403, 'This app is "encrypted only". Pair this browser or machine in Settings → Remote access.')
  return app
}
async function grantFor(req: http.IncomingMessage) {
  const b = await json(req), what = String(b.what ?? 'artifacts'), who = whoIs(req.headers)
  if (what !== 'artifacts') {
    const x = appOf(what)
    if (!x || x.app.state !== 'open' || !levelIn(who, x.meta.workspace)) throw new HttpError(404, 'This app is not open. Ask the session to open it again.')
  }
  return grant(String(req.headers[KEY_HEADER]), b.pub, what)
}
async function e2eApi(req: http.IncomingMessage, res: http.ServerResponse, method: string, what: string | undefined) {
  const caller = callerOf(req.headers), tunnel = !!req.headers[TUNNEL_HEADER]
  // Between two paired machines: each checks what it takes from the other.
  if (method === 'POST' && what === 'sync' && tunnel && caller?.kind === 'machine') return send(res, 200, await e2eSync(caller, await json(req)))
  // The keys of your machines, for a paired browser.
  if (method === 'GET' && what === 'peers' && tunnel) return send(res, 200, e2ePeers())
  // A key for an artifact's frame in a paired browser.
  if (method === 'POST' && what === 'grant' && tunnel && caller?.kind === 'web') {
    try { return send(res, 200, await grantFor(req)) } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message) }
  }
  // A paired browser's push subscription: its notifications then come encrypted end to end.
  if (method === 'POST' && what === 'push' && tunnel) return send(res, 200, { ok: keepSub((await json(req)).sub) })
  if (!mayE2e(req.headers)) throw new HttpError(403, 'Only the machine itself, or a paired browser, can do this')
  if (method === 'GET' && !what) return send(res, 200, e2eState())
  if (method !== 'POST') throw new HttpError(404, 'Not found')
  const b = await json(req)
  try {
    if (what === 'level') setLevel(b.level)
    else if (what === 'host') hostOpen(!!b.on)
    else if (what === 'host-answer') hostAnswer(b.ok === true, b.code)
    else if (what === 'guest') guestStart(String(b.machine ?? ''))
    else if (what === 'guest-answer') guestAnswer(b.ok === true, b.code)
    else if (what === 'guest-cancel') guestCancel()
    else if (what === 'remove') removeDevice(String(b.pub ?? ''))
    else if (what === 'plain') goPlain(String(b.machine ?? ''), b.on === true)
    else throw new HttpError(404, 'Not found')
  } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message) }
  return send(res, 200, e2eState())
}

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const parts = url.pathname.split('/').slice(2) // after /api
  const method = req.method ?? 'GET'
  const [a, id, b, c] = parts
  // A request no route answers says which one it was, so its error is of use where it shows.
  const notFound = () => new HttpError(404, `Not found: ${method} ${url.pathname}`)
  // A caller through web.codinger.app: only what this machine shares with it (server/sharing.ts).
  const who = whoIs(req.headers)
  checkApi(who, method, parts, (what) => new HttpError(404, what))

  // This machine's artifacts, for another machine's own page (server/apps.ts, doorTo).
  if (a === 'app' && id === ARTIFACTS_DOOR) {
    if (!req.headers[APP_HEADER] || !who.remote || !who.machine) throw notFound()
    return artifactDoor(req, res, url.pathname.slice(APP_PATH.length + id.length) + url.search)
  }
  // A local app, for its own address on the hub, or for another machine's server (server/apps.ts).
  if (a === 'app' && id) {
    const x = req.headers[APP_HEADER] ? appOf(id) : null
    if (!x || !levelIn(who, x.meta.workspace) || (who.remote && !who.access)) throw notFound()
    const plain = who.remote && !who.encrypted
    if (plain && (x.app.encryptedOnly || x.meta.encryptedOnly)) throw new HttpError(403, 'This app is "encrypted only". Pair this browser or machine in Settings → Remote access.')
    return await appRequest(id, url.pathname.slice(APP_PATH.length + id.length) + url.search, req, res, levelIn(who, x.meta.workspace) !== 'write')
  }
  // Where this machine's own page shows an app: a port here. machine: the app is on that one.
  if (a === 'app-door' && id && method === 'GET') {
    if (who.remote) throw notFound()
    const far = url.searchParams.get('machine') ?? ''
    if (!(APP_ID.test(id) || (id === ARTIFACTS_DOOR && far)) || (far && !/^[a-z0-9-]{1,40}$/.test(far)) || (!far && !appOf(id))) throw notFound()
    return send(res, 200, { port: await doorTo(`${far}~${id}`, id, far ? (p, init) => farFetch(`/m/${far}${APP_PATH}${id}${p}`, init) : undefined) })
  }

  // Remote access (server/remote.ts): set up on this machine only, not from the web.
  if (a === 'remote') {
    if (method === 'GET' && !id) return send(res, 200, remoteStatus())
    if (id === 'e2e') return await e2eApi(req, res, method, b)
    if (req.headers['x-codinger-remote']) throw new HttpError(403, 'Set up remote access on the machine itself')
    if (method === 'POST' && id === 'link') { const b = await json(req); return send(res, 200, await remoteLink(String(b.name ?? ''), b.hub ? String(b.hub) : undefined)) }
    if (method === 'POST' && id === 'cancel') { remoteCancelLink(); return send(res, 200, remoteStatus()) }
    if (method === 'POST' && id === 'on') { remoteOn(!!(await json(req)).on); return send(res, 200, remoteStatus()) }
    if (method === 'POST' && id === 'forget') { remoteForget(); return send(res, 200, remoteStatus()) }
    if (method === 'POST' && id === 'hub') { remoteHub(String((await json(req)).hub ?? '')); return send(res, 200, remoteStatus()) }
    if (method === 'GET' && id === 'sharing') return send(res, 200, sharing())
    if (method === 'PUT' && id === 'sharing') return send(res, 200, setSharing(await json(req)))
  }

  // What the default model ('') and each alias ran last time, for the model picker.
  if (a === 'models' && method === 'GET' && !id) return send(res, 200, { ran: aliasModels((await providers()).find((p) => p.id === 'claude')?.version), versions: mergeVersions(foundModels().ids) })
  // The agent CLIs found on this machine (server/providers.ts); ?fresh=1 looks again at once.
  if (a === 'providers' && method === 'GET' && !id) return send(res, 200, await providers(url.searchParams.get('fresh') === '1'))
  if (a === 'agent-logos' && method === 'GET' && !id) return send(res, 200, customLogos())
  // The API prices of other agents' models (server/agentprices.ts): where from and when; POST loads them again.
  if (a === 'agent-prices' && method === 'GET' && !id) return send(res, 200, pricesStatus())
  if (a === 'agent-prices' && method === 'POST' && !id) return send(res, 200, await refreshPrices())
  if (a === 'agent-logos' && method === 'DELETE' && !id) { removeLogos(); return send(res, 200, customLogos()) }
  // The preview card of a link (server/linkpreview.ts); null when it has none.
  // ?more=1: the rows of the card that load only when it shows.
  if (a === 'link-preview' && method === 'GET' && !id) return send(res, 200, await linkPreview(url.searchParams.get('url') ?? '', url.searchParams.get('more') === '1') ?? { preview: null, at: Date.now(), keep: 60_000 })
  // The video file of a post on X, for a document's player (server/xvideo.ts); src null when it has none.
  // The page gets only the address of this server's copy (x-video-file), not X's.
  if (a === 'x-video' && method === 'GET' && !id) {
    const post = url.searchParams.get('post') ?? '', v = await xVideo(post)
    return send(res, 200, v ? { ...v, src: `/api/x-video-file?post=${post}`, poster: undefined } : { src: null })
  }
  if (a === 'x-video-file' && method === 'GET' && !id) return await xVideoFile(req, res, url.searchParams.get('post') ?? '')
  // The extras (server/extras.ts), for Settings; prefetch: the hosts whose cards the page gets in advance.
  if (a === 'extras' && method === 'GET' && !id) return send(res, 200, { extras: await extrasInfo(), prefetch: await extraPrefetchHosts() })

  if (a === 'images' && method === 'GET') {
    const file = imageFile(url.pathname)
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'No such image')
    res.writeHead(200, { 'content-type': `image/${path.extname(file).slice(1).replace('jpg', 'jpeg')}`, 'cache-control': 'max-age=31536000, immutable' })
    fs.createReadStream(file).pipe(res)
    return
  }
  if (a === 'media' && method === 'GET') {
    // Kept by content, so never changes. A page or an SVG is sandboxed: it does not run as Codinger.
    const file = await mediaFile(url.pathname)
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'No such file')
    const kind = mediaKind(file)
    const size = fs.statSync(file).size
    const head = {
      'content-type': mediaType(file), 'x-content-type-options': 'nosniff', 'cache-control': 'max-age=31536000, immutable', 'accept-ranges': 'bytes',
      ...(kind === 'page' ? { 'content-security-policy': 'sandbox allow-scripts allow-popups' } : kind === 'image' || kind === 'file' ? { 'content-security-policy': 'sandbox' } : {}),
      ...(kind === 'file' && mediaType(file) === 'application/octet-stream' ? { 'content-disposition': 'attachment' } : {}),
    }
    return sendFile(req, res, file, size, head)
    return
  }
  if (a === 'tasks') {
    if (!id && method === 'GET') return send(res, 200, filterTasks(who, allTasks()))
    if (id && b === 'log' && method === 'GET') { const f = url.searchParams.get('from'); return send(res, 200, readLog(id, f == null ? undefined : Number(f))) }
    if (id && b === 'search' && method === 'GET') return send(res, 200, searchLog(id, url.searchParams.get('q') ?? ''))
    if (id && b === 'stop' && method === 'POST') return send(res, 200, stopTask(id, 'user'))
    if (id && !b && method === 'DELETE') { removeTask(id); return send(res, 200, { ok: true }) }
  }
  // A chrome:// page from a board (Board.tsx): a page cannot open one itself. Only Chrome's own
  // pages, only on a Mac, and only from this machine's page.
  if (a === 'open-url' && method === 'POST') {
    const u = String((await json(req)).url ?? '')
    if (req.headers['x-codinger-remote'] || process.platform !== 'darwin' || !/^chrome:\/\/[\w./?=&#-]+$/.test(u)) throw new HttpError(400, 'Codinger opens only chrome:// pages, on a Mac')
    execFile('open', ['-a', 'Google Chrome', u], () => {})
    return send(res, 200, { ok: true })
  }
  if (a === 'images' && method === 'POST') return send(res, 200, saveImage(String((await json(req)).dataUrl ?? '')))
  // Attention data from the page (server/attention.ts): a batch of records, and the sums for Settings.
  if (a === 'attention' && !id && method === 'POST') return send(res, 200, recordAttention(await json(req)))
  if (a === 'attention' && id === 'stats' && method === 'GET') return send(res, 200, attentionStats(Number(url.searchParams.get('days')) || 7))
  if (a === 'artifacts') {
    if (!id && method === 'GET') { const m = artifactsMsg(); return send(res, 200, m.type === 'artifacts' ? { ...m, artifacts: artifactsFor(who, m.artifacts) } : m) }
    if (id && b === 'publish' && method === 'POST') {
      const body = await json(req)
      const vis = ['public', 'unlisted', 'private'].includes(body.visibility) ? body.visibility : undefined
      // It runs on; the page follows it in the artifact's publishing.
      try { startPublish(id, { visibility: vis, note: typeof body.note === 'string' ? body.note : undefined, v: Number(body.v) || undefined, replace: body.replace === true, pictures: body.pictures === true || body.pictures === 'new' }, (w) => askPictures(w, body.pictures === 'new')) }
      catch (e) { throw new HttpError(400, (e as Error).message) }
      return send(res, 200, { ok: true })
    }
    if (id && b === 'encrypted' && method === 'POST') {
      if (!mayE2e(req.headers, who)) throw new HttpError(403, 'Change this on the machine itself, or in a paired browser')
      const on = (await json(req)).on === true
      if (on && e2eLevel() === 'off') throw new HttpError(400, 'Turn end-to-end encryption on first (Settings → Remote access)')
      try { sealArtifact(id, on) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged()
      return send(res, 200, { ok: true })
    }
    if (id && b === 'star' && method === 'POST') {
      try { starArtifact(id, (await json(req)).on === true) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged()
      return send(res, 200, { ok: true })
    }
    if (id && b === 'title' && method === 'POST') {
      try { renameArtifact(id, String((await json(req)).title ?? '')) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged()
      return send(res, 200, { ok: true })
    }
    // What versions changed: { notes: { <version>: "a few words" } }.
    if (id && b === 'notes' && method === 'POST') {
      const notes = (await json(req)).notes
      if (!notes || typeof notes !== 'object') throw new HttpError(400, 'Send { notes: { <version>: "what it changed" } }.')
      try { noteVersions(id, notes) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged()
      return send(res, 200, { ok: true })
    }
    if (id && b === 'archive' && method === 'POST') {
      try { archiveArtifact(id, (await json(req)).on === true) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged()
      return send(res, 200, { ok: true })
    }
    // Lock it so that it cannot be published, or unlock it. Only the page unlocks: a request with
    // no Origin (curl from an agent's shell) cannot.
    if (id && b === 'protect' && method === 'POST') {
      const body = await json(req)
      const on = body.on === true
      if (!on && !req.headers.origin && !req.headers['x-codinger-remote']) throw new HttpError(403, 'Only the user can unlock a protected artifact, in the Publish menu of its pane.')
      try { return send(res, 200, await protectArtifact(id, on, body.purge === true)) }
      catch (e) { throw new HttpError(400, (e as Error).message) }
    }
    // prolifica.run(action, args) from the page, through Codinger's page (web/src/components/PageRun.ts).
    // Only the page allows an action: a request with no Origin (curl from an agent's shell) cannot.
    if (id && b === 'run' && method === 'POST') {
      const body = await json(req)
      const fromUser = !!(req.headers.origin || req.headers['x-codinger-remote'])
      try {
        const r = runAction({ artifact: id, action: String(body.action ?? ''), args: body.args, sid: typeof body.sid === 'string' ? body.sid : undefined, approve: body.approve, fromUser, known: (x) => sessions.has(x) })
        if ('approve' in r) return send(res, 200, r)
        return send(res, 200, { run: { ...runOf(r.task, sessions.get(r.task.sid)?.meta.title), joined: r.joined } })
      } catch (e) { throw e instanceof ActionError ? new HttpError(400, e.message) : e }
    }
    // The run of an action now, or its last one (?action=), or one run (?task=).
    if (id && b === 'runs' && method === 'GET') {
      const task = url.searchParams.get('task')
      const t = task ? taskOf(task) : lastRun(id, url.searchParams.get('action') ?? '')
      return send(res, 200, t?.action?.artifact === id ? runOf(t, sessions.get(t.sid)?.meta.title) : null)
    }
    // The user closed the notice of a publish that ended.
    if (id && b === 'publishing' && method === 'DELETE') { forgetPublish(id); return send(res, 200, { ok: true }) }
    if (id && b === 'visibility' && method === 'POST') {
      const vis = (await json(req)).visibility
      if (!['public', 'unlisted', 'private'].includes(vis)) throw new HttpError(400, 'visibility: public, unlisted or private')
      try { return send(res, 200, await setVisibility(id, vis)) }
      catch (e) { throw new HttpError(400, (e as Error).message) }
      finally { artifactsChanged() }
    }
  }
  if (a === 'prolifica') {
    // The browser comes back here from approving Codinger on Prolifica.
    if (id === 'callback' && method === 'GET') {
      let err = ''
      try { await connectCallback(url) } catch (e) { err = (e as Error).message }
      artifactsChanged()
      const text = err ? `Codinger could not connect to Prolifica: ${err}` : 'Codinger is connected to Prolifica. You can close this tab.'
      res.writeHead(err ? 400 : 200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><meta charset="utf-8"><title>Prolifica</title><body style="font:15px system-ui;padding:40px">${text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}${err ? '' : '<script>setTimeout(()=>close(),1500)</script>'}`)
      return
    }
    if (id === 'connect' && method === 'POST') return send(res, 200, { url: await connectUrl(`http://${req.headers.host}/api/prolifica/callback`) })
    if (!id && method === 'DELETE') { prolificaDisconnect(); artifactsChanged(); return send(res, 200, { ok: true }) }
  }
  if (a === 'restart' && method === 'POST') {
    send(res, 200, { ok: true })
    setTimeout(restart, 100)
    return
  }
  // The update from origin/main (server/update.ts): now, or by an agent in Codinger's own checkout.
  if (a === 'update' && method === 'POST' && id === 'now') return send(res, 200, await updateNow())
  if (a === 'update' && method === 'POST' && id === 'agent') {
    const s = createSession({ cwd: ROOT, title: 'Update Codinger' })
    const p: Part[] = [{ kind: 'text', text: updatePrompt() }]
    s.send(p, hiddenFor(s, p))
    return send(res, 200, s.meta)
  }
  if (a === 'files') {
    const p = url.searchParams.get('path') ?? ''
    const known = trackedFiles().includes(p)
    if (!id && method === 'GET') return send(res, 200, trackedFiles().map((f) => ({
      path: f, builtIn: BUILT_IN().includes(f), exists: fs.existsSync(f), versions: versions(f).length, last: versions(f).at(-1)?.ts ?? null,
    })))
    if (id === 'blame' && method === 'GET') { if (!known) throw new HttpError(404, 'Not a tracked file'); return send(res, 200, blame(p)) }
    if (!id && method === 'PUT') {
      if (!known) throw new HttpError(404, 'Not a tracked file')
      const body = await json(req)
      if (typeof body.text !== 'string') throw new HttpError(400, 'text must be a string')
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, body.text)
      recordVersion(p, { kind: 'settings' })
      return send(res, 200, blame(p))
    }
    if (id === 'track' && method === 'POST') {
      const f = path.resolve(expandHome(String((await json(req)).path ?? '').trim()))
      if (!f || f === '/') throw new HttpError(400, 'Give a file path')
      if (!trackedFiles().includes(f)) { settings = { ...settings, trackedFiles: [...(settings.trackedFiles ?? []), f] }; saveSettings(settings) }
      recordVersion(f, { kind: 'initial' })
      return send(res, 200, { path: f })
    }
    if (id === 'track' && method === 'DELETE') {
      settings = { ...settings, trackedFiles: (settings.trackedFiles ?? []).filter((f) => f !== p) }
      saveSettings(settings)
      return send(res, 200, { ok: true })
    }
    throw notFound()
  }
  if (a === 'agents-md' && method === 'GET') return send(res, 200, { path: AGENTS_FILE, text: readAgentsMd() })
  if (a === 'agents-md' && method === 'PUT') {
    const body = await json(req)
    if (typeof body.text !== 'string') throw new HttpError(400, 'text must be a string')
    writeAgentsMd(body.text)
    recordVersion(AGENTS_FILE, { kind: 'settings' })
    checkPrompts()
    return send(res, 200, { path: AGENTS_FILE, text: body.text })
  }
  if (a === 'groups' && id && b === 'workspace' && method === 'POST') {
    groupToWorkspace(id, String((await json(req)).workspace ?? ''))
    return send(res, 200, settings)
  }
  if (a === 'settings' && method === 'PUT') {
    const body = await json(req)
    // A caller that sees only some workspaces has only some in its list: it must not set the list.
    if (who.remote && !who.access?.all) { delete body.workspaces; delete body.wsState; delete body.groups }
    settings = {
      ...settings,
      ...(typeof body.selfRestart === 'boolean' ? { selfRestart: body.selfRestart } : {}),
      ...(typeof body.resumeCut === 'boolean' ? { resumeCut: body.resumeCut } : {}),
      ...(['ask', 'always', 'never'].includes(body.autoUpdate) ? { autoUpdate: body.autoUpdate } : {}),
      ...(body.keys ? { keys: cleanKeymap(body.keys) } : {}),
      ...(body.appearance ? { appearance: cleanAppearance(body.appearance) } : {}),
      ...(Array.isArray(body.groups) ? { groups: body.groups.filter((g: any) => g && g.id).map((g: any) => ({ id: String(g.id), name: String(g.name ?? '').trim() || 'Group', ...(g.workspace && g.workspace !== MAIN ? { workspace: String(g.workspace) } : {}) })) } : {}),
      ...(Number.isFinite(body.cacheGuard) && body.cacheGuard >= 0 ? { cacheGuard: Math.round(body.cacheGuard) } : {}),
      ...(typeof body.notes === 'boolean' ? { notes: body.notes } : {}),
      ...(typeof body.ownPrompt === 'boolean' ? { ownPrompt: body.ownPrompt } : {}),
      ...(typeof body.estimates === 'boolean' ? { estimates: body.estimates } : {}),
      ...(PREVIEW_MODES.some(([m]) => m === body.linkPreviews) ? { linkPreviews: body.linkPreviews } : {}),
      ...(Array.isArray(body.linkPrefetch) ? { linkPrefetch: hostList(body.linkPrefetch) } : {}),
      ...(Array.isArray(body.linkNoImages) ? { linkNoImages: hostList(body.linkNoImages) } : {}),
      ...(Array.isArray(body.linkNoText) ? { linkNoText: hostList(body.linkNoText) } : {}),
      // One switch at a time: { extra: { id, on } }.
      ...(body.extra && typeof body.extra.id === 'string' && typeof body.extra.on === 'boolean' ? { extras: { ...settings.extras, [body.extra.id]: body.extra.on } } : {}),
      ...(Number.isFinite(body.keepWarmHours) && body.keepWarmHours >= 0 ? { keepWarmHours: Math.min(48, body.keepWarmHours) } : {}),
      ...(Number.isFinite(body.keepWarmMax) && body.keepWarmMax > 0 ? { keepWarmMax: Math.round(body.keepWarmMax) } : {}),
      ...(Number.isFinite(body.keepWarmUsage) && body.keepWarmUsage > 0 ? { keepWarmUsage: Math.min(100, body.keepWarmUsage) } : {}),
      ...(isTone(body.emojiTone) ? { emojiTone: body.emojiTone } : {}),
      // One emoji's own tone at a time: { emojiToneFor: { emoji, tone } }; tone null: back to emojiTone.
      ...(body.emojiToneFor ? { emojiTones: setOwnTone(settings.emojiTones ?? {}, body.emojiToneFor.emoji, body.emojiToneFor.tone) } : {}),
      ...(typeof body.mcpStartOff === 'boolean' ? { mcpStartOff: body.mcpStartOff } : {}),
      ...(typeof body.remoteMailAll === 'boolean' ? { remoteMailAll: body.remoteMailAll } : {}),
      ...(typeof body.noInterrupts === 'boolean' ? { noInterrupts: body.noInterrupts } : {}),
      ...(typeof body.interruptCritical === 'boolean' ? { interruptCritical: body.interruptCritical } : {}),
      ...(typeof body.mcpClaude === 'boolean' ? { mcpClaude: body.mcpClaude } : {}),
      ...(Array.isArray(body.mcpAlways) ? { mcpAlways: body.mcpAlways.map(String) } : {}),
      ...(body.plan && Number.isFinite(body.plan.usd) && body.plan.usd >= 0 ? { plan: { tier: String(body.plan.tier ?? ''), usd: body.plan.usd, ...(body.plan.yearly ? { yearly: true } : {}) } } : {}),
      // One agent's plan price at a time: { agentPlan: { id, plan, usd } }.
      ...(body.agentPlan && isProvider(body.agentPlan.id) && Number.isFinite(body.agentPlan.usd) && body.agentPlan.usd >= 0
        ? { agentPlans: { ...settings.agentPlans, [body.agentPlan.id]: { plan: String(body.agentPlan.plan ?? ''), usd: body.agentPlan.usd } } } : {}),
      ...(body.attention && typeof body.attention === 'object'
        ? { attention: { ...settings.attention, ...Object.fromEntries(['parts', 'views', 'input', 'reading'].filter((k) => typeof body.attention[k] === 'boolean').map((k) => [k, body.attention[k]])) } } : {}),
      ...(body.reviewSeen ? { reviewSeen: { ...settings.reviewSeen, ...Object.fromEntries(['week', 'month'].filter((k) => typeof body.reviewSeen[k] === 'string').map((k) => [k, body.reviewSeen[k]])) } } : {}),
    }
    // A reaction: one more use of that emoji. The first one also brings what the browser counted before.
    if (typeof body.emojiUsed === 'string' && body.emojiUsed.length <= 32) {
      const before = settings.emoji ?? cleanEmojiUse(body.emojiSeed)
      settings = { ...settings, emoji: bumpEmoji(before, body.emojiUsed) }
      if (typeof body.emojiSession === 'string' && body.emojiSession) settings = { ...settings, emojiSessions: bumpSessionEmoji(settings.emojiSessions ?? {}, body.emojiSession, body.emojiUsed) }
    }
    // Changes to the workspaces; or, from a page from before December 2026, a whole list.
    if (body.wsState && typeof body.wsState === 'object') applyWs(cleanWsState(body.wsState))
    else if (Array.isArray(body.workspaces)) applyWs(listAsChanges(body.workspaces, Number.isFinite(body.workspacesAt) ? body.workspacesAt : Date.now(), body.moveTo && typeof body.moveTo === 'object' ? body.moveTo : {}))
    saveSettings(settings)
    setExtras(settings.extras)
    broadcast({ type: 'settings', settings })
    if (body.autoUpdate) updateModeChanged()
    return send(res, 200, settings)
  }
  // What the usage meter has measured, to see how steady its estimate is.
  // What a new session in a folder starts with, by category.
  // Your MCP servers in a folder, found by a probe (server/mcpservers.ts).
  // Add a server with `claude mcp add` (the form in the MCP dialog); the page then looks for servers again.
  if (a === 'mcp' && id === 'add' && method === 'POST') {
    const body = await json(req)
    const cwd = path.resolve(expandHome(String(body.cwd ?? '~')))
    const name = String(body.name ?? '').trim(), target = String(body.target ?? '').trim()
    const transport = ['http', 'sse', 'stdio'].includes(body.transport) ? body.transport as string : 'http'
    const scope = ['local', 'project', 'user'].includes(body.scope) ? body.scope as string : 'local'
    if (!/^[\w.-]+$/.test(name)) throw new HttpError(400, 'Give the server a name of letters, digits, ".", "-" or "_"')
    if (!target) throw new HttpError(400, transport === 'stdio' ? 'Give the command that starts the server' : 'Give the URL of the server')
    const lines = (x: unknown) => Array.isArray(x) ? x.map((l) => String(l).trim()).filter(Boolean) : []
    const opts = transport === 'stdio' ? lines(body.env).flatMap((e) => ['-e', e]) : lines(body.headers).flatMap((h) => ['-H', h])
    const args = ['mcp', 'add', '-t', transport, '-s', scope, name, ...opts, '--', ...(transport === 'stdio' ? splitArgs(target) : [target])]
    await new Promise<void>((resolve, reject) => execFile(CLAUDE, args, { cwd, env: childEnv(), timeout: 30_000, windowsHide: true }, (err, _out, errOut) =>
      err ? reject(new HttpError(400, String(errOut).trim() || err.message)) : resolve()))
    return send(res, 200, { ok: true })
  }
  // Remove a server you added with Claude Code (not a claude.ai connector) with `claude mcp remove`.
  if (a === 'mcp' && id === 'remove' && method === 'POST') {
    const body = await json(req)
    const cwd = path.resolve(expandHome(String(body.cwd ?? '~')))
    const name = String(body.name ?? '').trim()
    if (!['local', 'project', 'user'].includes(body.scope)) throw new HttpError(400, 'Claude Code can remove only a server added in this folder, this project or all folders')
    if (!name) throw new HttpError(400, 'No server name')
    await new Promise<void>((resolve, reject) => execFile(CLAUDE, ['mcp', 'remove', '-s', body.scope, name], { cwd, env: childEnv(), timeout: 30_000, windowsHide: true }, (err, _out, errOut) =>
      err ? reject(new HttpError(400, String(errOut).trim() || err.message)) : resolve()))
    return send(res, 200, { ok: true })
  }
  if (a === 'mcp' && method === 'GET') return send(res, 200, serversFor(path.resolve(expandHome(url.searchParams.get('cwd') || '~'))).map(({ config: _, ...x }) => x))
  if (a === 'mcp' && method === 'POST') {
    const cwd = path.resolve(expandHome(String((await json(req)).cwd ?? '~')))
    let found
    try { found = await probe(cwd) } catch (e) { throw new HttpError(500, (e as Error).message) }
    // Sessions there stop asking, and get the configs of servers turned on before Codinger knew them.
    for (const x of sessions.values()) if (x.meta.cwd === cwd && x.meta.mcp) {
      delete x.meta.mcp.missing
      if (x.meta.mcp.on.length) x.setMcp(serversOn(x.meta))
    }
    metaChanged()
    return send(res, 200, found)
  }
  if (a === 'context' && method === 'GET') {
    const cwd = path.resolve(expandHome(url.searchParams.get('cwd') || '~'))
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new HttpError(400, `Not a directory: ${cwd}`)
    try { return send(res, 200, { cwd, text: await startContext(cwd, url.searchParams.get('fresh') === '1') }) } catch (e) { throw new HttpError(500, (e as Error).message) }
  }
  // Your plan, and day-by-day spend at API prices, for the cost view (shared/costs.ts).
  if (a === 'costs' && method === 'GET') return send(res, 200, await costs.reply())
  // Estimates in agent time and dollars, next to what the work took (server/estimates.ts).
  if (a === 'estimates' && method === 'GET') return send(res, 200, estimatesReply((sid) => sessions.get(sid)?.meta.title))
  // Tokens and spend by conversation and folder, from Codinger's copy of the transcripts (shared/usage.ts).
  if (a === 'usage' && method === 'GET') {
    const title = (id: string) => sessions.get(id)?.meta.title ?? null
    if (id === 'ledger') {
      // A caller that does not see a session gets no title for it (server/sharing.ts).
      const shown = (cid: string | null | undefined) => !who.remote || (!!cid && !seals(who, cid) && !!sessions.get(cid) && levelIn(who, sessions.get(cid)!.meta.workspace) != null && sessions.get(cid)!.meta.kind === 'worker')
      let sums: Record<string, string> | undefined
      try { sums = JSON.parse(url.searchParams.get('sums') ?? 'null') ?? undefined } catch {}
      return send(res, 200, { ...usageLedger.ledger(title, Number(url.searchParams.get('after')) || 0, sums, shown), costs: costs.days(), rate: meter.rate() })
    }
    if (id === 'sync') { await usageLedger.sync(); return send(res, 200, usageLedger.reply(title)) }
    return send(res, 200, usageLedger.reply(title))
  }
  if (a === 'meter' && method === 'GET') return send(res, 200, { rate: meter.rate(), five: meter.pairs('five'), seven: meter.pairs('seven') })
  // The palette's search of the transcripts (server/search.ts), over the sessions this caller sees.
  if (a === 'search' && !id && method === 'GET') {
    const ids = [...sessions.values()].filter((x) => x.meta.kind === 'worker' && !seals(who, x.meta.id) && (!who.remote || levelIn(who, x.meta.workspace) != null)).map((x) => x.meta.id)
    return send(res, 200, searchTranscripts(ids, url.searchParams.get('q') ?? ''))
  }
  if (a === 'history' && !id && method === 'GET') {
    const byClaude = new Map(metas().map((m) => [m.claudeSessionId, m.id]))
    const sidOf = (h: { id: string; title: string }) => byClaude.get(h.id) ?? /^codinger-([0-9a-f]{8})$/.exec(h.title)?.[1] ?? ''
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    // The newest 300 that a person had in a terminal, and the newest 300 that a program ran (script), but not
    // Codinger's own runs.
    let own = 0, runs = 0
    const items = listHistory()
      .filter((h) => !(h.script && sidOf(h)) && !h.continuedIn && !h.cwd.startsWith(DATA) && !seals(who, sidOf(h)))
      .filter((h) => !q || `${h.title} ${h.cwd} ${h.firstPrompt} ${h.lastPrompt}`.toLowerCase().includes(q))
      .filter((h) => (h.script ? ++runs : ++own) <= 300)
      // Codinger names each Claude Code run it starts after its session (claudeName). A session
      // can have older conversations, and a deleted session leaves its conversations: they all
      // come from Codinger, not from a terminal.
      .map((h) => ({ ...h, codingerId: sidOf(h) || null }))
    return send(res, 200, items)
  }
  if (a === 'history' && id && b === 'resume' && method === 'POST' && metas().some((m) => seals(who, m.id) && conversationsOf(m).includes(id))) throw new HttpError(403, 'This session is "encrypted only"')
  if (a === 'history' && id && b === 'resume' && method === 'POST') return send(res, 200, resumeHistory(id).meta)
  if (a === 'recent-dirs' && method === 'GET') {
    const seen = new Map<string, { path: string; ts: number; source: string }>()
    const add = (p: string, ts: number, source: string) => {
      if (p.startsWith(DATA)) return
      const cur = seen.get(p)
      if (!cur || cur.ts < ts) seen.set(p, { path: p, ts, source: cur && cur.source !== source ? 'both' : source })
    }
    for (const m of metas()) if (m.kind === 'worker' && !seals(who, m.id)) add(m.cwd, m.lastActivity, 'codinger')
    for (const h of listHistory()) if (!h.script) add(h.cwd, h.mtime, 'claude')
    const dirs = [...seen.values()].filter((d) => fs.existsSync(d.path)).sort((x, y) => y.ts - x.ts).slice(0, 60)
    return send(res, 200, dirs)
  }
  if (a === 'fs' && id === 'dirs' && method === 'GET') {
    const p = expandHome(url.searchParams.get('path') || '~')
    try { return send(res, 200, listDirs(p, url.searchParams.get('hidden') === '1')) } catch { throw new HttpError(400, `Can't read ${p}`) }
  }
  if (a === 'fs' && id === 'search' && method === 'GET') return send(res, 200, await searchFolders(url.searchParams.get('q') ?? ''))
  if (a === 'fs' && id === 'stat' && method === 'GET') {
    const p = path.resolve(expandHome((url.searchParams.get('path') || '').trim() || '~'))
    let kind: 'dir' | 'file' | 'missing' = 'missing'
    try { kind = fs.statSync(p).isDirectory() ? 'dir' : 'file' } catch {}
    return send(res, 200, { path: p, kind })
  }
  if (a === 'fs' && id === 'exists' && method === 'POST') {
    // Paths named in a reply (absolute, ~/, or under the session's directory, maybe with :line): which are there.
    // sid and seq: the session and the message, for a path relative to a worktree (server/files.ts locate).
    const body = await json(req)
    const cwd = expandHome(String(body.cwd ?? '~'))
    const from = sessions.get(String(body.sid)), seq = Number(body.seq)
    const out: Record<string, string | null> = {}
    for (const p of (Array.isArray(body.paths) ? body.paths : []).slice(0, 200).map(String)) {
      const bare = p.replace(/(:\d+){1,2}$/, '')
      const abs = path.resolve(cwd, expandHome(from && seq ? locate(from.meta, from.getEvents(), bare, seq) : bare))
      out[p] = fs.existsSync(abs) ? abs : null
    }
    return send(res, 200, out)
  }
  if (a === 'fs' && id === 'upload' && method === 'POST') {
    // A file you attached to a message, put in the session's directory as it is; a name already there
    // gets " (2)". The message then names the file (shared/files.ts). It comes in parts (size: of the
    // whole file; id and at: which upload the part goes on, and where), so the page can show how far it
    // is. It gets its name when all of it is here; until then it is a hidden file. An older page sends
    // the whole file as one body, with no size.
    const q = url.searchParams, part = await bytes(req)
    const size = q.has('size') ? Number(q.get('size')) : part.length, at = Number(q.get('at') ?? 0)
    if (!size) throw new HttpError(400, 'The file is empty, so it was not saved')
    if (!(size <= 2_000_000_000)) throw new HttpError(413, 'Files over 2 GB do not upload')
    const uid = q.get('id') ?? randomUUID()
    let u = uploads.get(uid)
    if (!u) {
      if (at || q.has('id')) throw new HttpError(404, 'The upload stopped. Attach the file again.')
      const dir = path.resolve(expandHome(q.get('dir') ?? ''))
      const want = path.basename(q.get('name') ?? '').replace(/[\x00-\x1f/\\:`]/g, '_').trim() || 'file'
      fs.mkdirSync(dir, { recursive: true })
      // A folder that Codinger keeps in .codinger (long pastes, web/src/components/Inputs.tsx) stays out of git, as the notes do.
      const ignore = path.join(dir, '.gitignore')
      if (path.basename(path.dirname(dir)) === '.codinger' && !fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
      u = { dir, want, tmp: path.join(dir, `.upload-${uid}`), size, got: 0 }
      fs.writeFileSync(u.tmp, '', { flag: 'wx' })
      uploads.set(uid, u)
    }
    const drop = () => { clearTimeout(u.timer); uploads.delete(uid); fs.rmSync(u.tmp, { force: true }) }
    if (!part.length || at !== u.got || size !== u.size || at + part.length > size) { drop(); throw new HttpError(400, `${u.want} did not arrive complete. Attach it again.`) }
    try { fs.appendFileSync(u.tmp, part) } catch (e) { drop(); throw e }
    u.got += part.length
    clearTimeout(u.timer)
    if (u.got < size) {
      // A page that closed sends no more.
      u.timer = setTimeout(drop, 10 * 60_000)
      u.timer.unref()
      return send(res, 200, { id: uid, got: u.got })
    }
    const ext = path.extname(u.want), stem = u.want.slice(0, u.want.length - ext.length) || u.want
    let name = u.want
    for (let n = 2; fs.existsSync(path.join(u.dir, name)); n++) name = `${stem} (${n})${ext}`
    try { fs.renameSync(u.tmp, path.join(u.dir, name)) } catch (e) { drop(); throw e }
    uploads.delete(uid)
    return send(res, 200, { name, size, got: size })
  }
  if (a === 'fs' && id === 'reveal' && method === 'POST') {
    // A folder opens in Finder; a file is shown selected in its folder.
    const p = path.resolve(expandHome(String((await json(req)).path ?? '')))
    if (!fs.existsSync(p)) throw new HttpError(404, `There is no ${p}`)
    const dir = fs.statSync(p).isDirectory()
    if (process.platform === 'darwin') execFile('open', dir ? [p] : ['-R', p])
    else execFile('xdg-open', [dir ? p : path.dirname(p)])
    return send(res, 200, { ok: true })
  }
  if (a === 'fs' && id === 'pick' && method === 'POST') {
    if (process.platform !== 'darwin') throw new HttpError(400, 'The native folder picker is macOS-only')
    const start = (await json(req)).path
    const def = start && fs.existsSync(expandHome(start)) ? ` default location (POSIX file "${expandHome(start).replace(/["\\]/g, '')}")` : ''
    const picked = await new Promise<string | null>((resolve) => {
      execFile('osascript', ['-e', `POSIX path of (choose folder with prompt "Choose a folder for the Claude session"${def})`], { timeout: 600_000 },
        (err, out) => resolve(err ? null : out.trim().replace(/\/$/, '') || null))
    })
    return send(res, 200, { path: picked })
  }
  if (a === 'runs' && id && method === 'POST') {
    // A command run from a <run> block ended (the Terminal script calls this).
    const run = runs.get(id)
    if (!run) throw new HttpError(404, 'No such run')
    runs.delete(id)
    let out = ''
    try { out = fs.readFileSync(run.log, 'utf8'); fs.rmSync(run.log, { force: true }) } catch { /* nothing recorded */ }
    // eslint-disable-next-line no-control-regex
    // Progress output redraws a line with \r: keep what each line ended as.
    const tail = out.replace(/\x1b\[[\d;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x04|\x08/g, '').replace(/^\^D/, '')
      .split('\n').map((l) => l.replace(/\r+$/, '').split('\r').pop()!).join('\n')
      .trimEnd().split('\n').slice(-20).join('\n').slice(-3000)
    broadcast({ type: 'run', sessionId: run.sid, token: id, code: Number(url.searchParams.get('code') ?? -1), tail })
    return send(res, 200, { ok: true })
  }
  if (a === 'login' && method === 'POST') {
    if (!id) startLogin()
    else if (id === 'code') { try { submitCode(String((await json(req)).code ?? '')) } catch (e) { throw new HttpError(400, (e as Error).message) } }
    else if (id === 'cancel') cancelLogin()
    else throw notFound()
    return send(res, 200, authState())
  }
  // The sessions here that a caller may see, for an agent on another machine (list_sessions with machine).
  if (a === 'inbox' && !id && method === 'GET') return send(res, 200, inboxList(who, metas()))
  if (a !== 'sessions') throw notFound()

  if (!id && method === 'POST') {
    const body = await json(req)
    // Its workspace: the one asked for, else its parent's (as createSession takes it).
    const ws = body.workspace ? String(body.workspace) : body.parentId ? sessions.get(String(body.parentId))?.meta.workspace : undefined
    if (levelIn(who, ws) !== 'write') throw new HttpError(403, `${remoteName()} does not let this caller start a session in that workspace`)
    return send(res, 200, createSession(body).meta)
  }
  // The sidebar's order for a set of siblings, top first.
  if (id === 'order' && method === 'PUT') {
    const { ids } = await json(req)
    if (!Array.isArray(ids)) throw new HttpError(400, 'ids must be a list')
    ids.forEach((x, i) => { const m = sessions.get(String(x))?.meta; if (m && (!who.remote || levelIn(who, m.workspace) === 'write')) m.order = i })
    metaChanged()
    return send(res, 200, { ok: true })
  }
  // Back to the default order: folders and sessions by latest activity.
  if (id === 'order' && method === 'DELETE') {
    for (const x of sessions.values()) delete x.meta.order
    metaChanged()
    return send(res, 200, { ok: true })
  }
  const s = get(id)
  // All of it: the hello message has archived sessions without some fields (listMeta).
  if (!b && method === 'GET') return send(res, 200, s.meta)
  if (!b && method === 'PATCH') {
    const body = await json(req)
    if (typeof body.title === 'string' && body.title.trim()) {
      // Undo of Claude's rename: remember the name undone, so Claude doesn't offer it again.
      if (body.undo && s.meta.titleBefore != null) s.meta.titleUndone = s.meta.title
      s.meta.title = body.title.trim()
      s.meta.titleByUser = true
      s.meta.titleBefore = undefined
    }
    // Into another sidebar group (null: none), with the sessions it started that were in its old one.
    if ((typeof body.group === 'string' || body.group === null) && s.meta.kind === 'worker') {
      const from = s.meta.group, to = body.group || undefined
      const move = (m: SessionMeta) => {
        m.group = to
        for (const c of sessions.values()) if (c.meta.parentId === m.id && c.meta.group === from) move(c.meta)
      }
      move(s.meta)
    }
    // Into another workspace, with the sessions it started that were in its old one. They go in
    // with no group there.
    if (typeof body.workspace === 'string' && s.meta.kind === 'worker') {
      if (levelIn(who, body.workspace) !== 'write') throw new HttpError(403, `${remoteName()} does not let this caller move a session to that workspace`)
      toWorkspace(s.meta, body.workspace)
    }
    if (typeof body.encryptedOnly === 'boolean') {
      if (!mayE2e(req.headers, who)) throw new HttpError(403, 'Change this on the machine itself, or in a paired browser')
      if (body.encryptedOnly && e2eLevel() === 'off') throw new HttpError(400, 'Turn end-to-end encryption on first (Settings → Remote access)')
      s.meta.encryptedOnly = body.encryptedOnly || undefined
      // A page that is not encrypted has the transcript open: it connects again, and gets the name only.
      if (body.encryptedOnly) for (const [ws, w] of sockets) if (w.remote && !w.encrypted) ws.close(1012, 'Encrypted only')
    }
    if (typeof body.starred === 'boolean' && s.meta.kind === 'worker') s.meta.starred = body.starred || undefined
    if (typeof body.archived === 'boolean' && s.meta.kind === 'worker') { s.meta.archived = body.archived; if (body.archived) { s.stop(); dropAsks(s.meta) } }
    // A thinking level mid-chat: only agents that take one (LIVE_EFFORT); Default is set at the start only.
    if (typeof body.effort === 'string') {
      if (!LIVE_EFFORT.includes(providerOf(s.meta))) throw new HttpError(400, `${PROVIDER_NAMES[providerOf(s.meta)].cli} takes its thinking level only when it starts`)
      if (!/^[a-z]{2,12}$/.test(body.effort)) throw new HttpError(400, 'No such thinking level')
      s.setEffort(body.effort)
    }
    if (MODES.includes(body.permissionMode)) {
      s.setPermissionMode(body.permissionMode)
      if (!AUTOPILOT_MODES.includes(body.permissionMode)) endAutopilot(s, 'you changed the permission mode')
    }
    metaChanged()
    return send(res, 200, s.meta)
  }
  if (!b && method === 'DELETE') {
    cancelFresh(s, false)
    s.stop()
    sessions.delete(id)
    forgetIcon(id)
    deleteEvents(id)
    forgetTokens(id)
    metaChanged()
    return send(res, 200, { ok: true })
  }
  // tail=n: the newest events, at least n when there are more, and whether earlier ones exist. before=seq: those
  // earlier ones. The page shows the tail first, as a long session takes long to load on a phone.
  if (b === 'events' && method === 'GET') {
    const ev = s.getEvents(), tail = Number(url.searchParams.get('tail')), before = url.searchParams.get('before')
    if (before != null) return send(res, 200, ev.filter((e) => e.seq < Number(before)))
    if (!(tail > 0)) return send(res, 200, ev)
    const at = tailStart(ev, tail, s.meta.unread ? s.meta.unreadAt : undefined)
    return send(res, 200, { events: ev.slice(at), more: at > 0 })
  }
  // Some of its messages, for the preview in the palette (server/search.ts).
  if (b === 'preview' && method === 'GET') {
    const seq = url.searchParams.get('seq')
    return send(res, 200, previewOf(s.meta.id, url.searchParams.get('q') ?? '', seq ? Number(seq) : null))
  }
  // Its transcript, published read-only (server/share.ts): what would go, and taking it down.
  if (b === 'share' && method === 'GET') {
    const { paths, ...preview } = buildShare(s.meta, s.getEvents(), settings, shareOpts(Object.fromEntries(url.searchParams)))
    return send(res, 200, preview)
  }
  if (b === 'share' && method === 'DELETE') {
    if (s.meta.share) await unpublishShare(s.meta.share)
    delete s.meta.share
    metaChanged()
    return send(res, 200, s.meta)
  }
  if (b === 'commands' && method === 'GET') return send(res, 200, [FRESH, ...(commands.get(id) ?? commandsFor(s.meta)).filter((x) => x.name !== FRESH.name)])
  // What one of its subagents did (server/subagent.ts): by the agent's id, or by its Agent call's id.
  if (b === 'agent' && method === 'GET') {
    const agent = url.searchParams.get('agent'), tool = url.searchParams.get('tool') ?? ''
    if ((agent && !/^[\w-]{1,100}$/.test(agent)) || !/^[\w-]{1,100}$/.test(tool)) throw new HttpError(400, 'Bad agent id')
    return send(res, 200, agentActivity(conversationsOf(s.meta), agent, tool))
  }
  if (b === 'mcp' && method === 'GET') {
    return send(res, 200, { servers: serversFor(s.meta.cwd), on: s.meta.mcp?.on ?? null })
  }
  if (b === 'fs' && method === 'GET') {
    // A folder or a file for the Files pane (server/files.ts): a folder's entries, or a file's size.
    // seq: the message that names the path, which can be relative to a worktree.
    const named = url.searchParams.get('path') || '.', seq = Number(url.searchParams.get('seq'))
    const abs = allowed(s.meta, s.getEvents(), seq ? locate(s.meta, s.getEvents(), named, seq) : named)
    let st: fs.Stats | null = null
    try { st = abs ? fs.statSync(abs) : null } catch {}
    if (!abs || !st) throw new HttpError(404, 'No such file, or not one this session can show')
    if (st.isDirectory()) return send(res, 200, { path: abs, kind: 'dir', entries: await listDir(abs) })
    return send(res, 200, { path: abs, kind: 'file', size: st.size, mtime: st.mtimeMs })
  }
  if (b === 'find' && method === 'GET') return send(res, 200, await findFiles(path.resolve(s.meta.cwd), url.searchParams.get('q') ?? ''))
  if (b === 'touched' && method === 'GET') {
    // The files the session read or changed, the newest first, for the Files pane (server/files.ts touchedBy).
    // A commit does not take a file off. Files that are gone and secret files are not on it.
    const out: { path: string; read?: number; wrote?: number }[] = []
    for (const [p, t] of touchedBy(s.meta, s.getEvents())) if (!isSecret(p) && fs.existsSync(p)) out.push({ path: p, ...t })
    return send(res, 200, out.reverse())
  }
  // If a local app of this session runs (server/apps.ts).
  if (b === 'app' && c && method === 'GET') return send(res, 200, await appStatus(s.meta, appFor(s.meta, c, who)))
  // The ids of the sessions that changed files in the app's folder, of those that this caller sees.
  if (b === 'app-editors' && c && method === 'GET') {
    const dir = appFor(s.meta, c, who).start?.cwd
    const seen = metas().filter((m) => m.kind === 'worker' && !seals(who, m.id) && levelIn(who, m.workspace) != null)
    return send(res, 200, dir ? await editorsOf(dir, seen) : [])
  }
  // The ids of the open apps whose files this session changed, of those that this caller sees.
  if (b === 'edited-apps' && method === 'GET') {
    const out: string[] = []
    for (const m of metas()) for (const app of m.apps ?? []) {
      if (app.state !== 'open' || !app.start || levelIn(who, m.workspace) == null) continue
      if (who.remote && !who.encrypted && (app.encryptedOnly || m.encryptedOnly)) continue
      if ((await editorsOf(app.start.cwd, [s.meta])).length) out.push(app.id)
    }
    return send(res, 200, out)
  }
  if (b === 'board' && method === 'GET') return send(res, 200, boardOf(s.meta.id))
  if (b === 'uncommitted' && method === 'GET') return send(res, 200, { files: await uncommitted(s.meta.cwd) })
  if (b === 'diff' && method === 'GET') {
    const abs = allowed(s.meta, s.getEvents(), url.searchParams.get('path') || '')
    if (!abs || !fs.existsSync(abs)) throw new HttpError(404, 'No such file, or not one this session can show')
    const d = await diffOf(abs)
    if (d.status !== 'changed' && d.status !== 'new') return send(res, 200, d)
    await refresh(s.meta.cwd)
    let real = abs
    try { real = fs.realpathSync(abs) } catch {}
    const who = await whoChanged(real)
    // The sessions that changed it with a shell command only have no edits, but a name.
    const authors = await authorsOf(abs)
    for (const id of new Set([...Object.values(who?.add ?? {}), ...Object.values(who?.del ?? {}), ...Object.values(who?.maybe ?? {}), ...Object.values(who?.git ?? {}), ...Object.values(who?.program ?? {})])) {
      const o = sessions.get(id)
      if (o && !authors.some((a) => a.id === id)) authors.push({ id, title: o.meta.title, edits: [] })
    }
    return send(res, 200, { ...d, authors, who })
  }
  if (b === 'file' && method === 'GET') {
    // A file in the session's directory (one you attached: name), or one the Files pane opens
    // (path: see server/files.ts), to show in the browser. Sandboxed, so a page among them does
    // not run as Codinger; run=1 lets a page run its scripts, still in the sandbox. The address
    // can end in the file's name (file/<name>), for the tab's title. Text of any kind comes as
    // text/plain, so a new tab shows it instead of saving it.
    const p = url.searchParams.get('path')
    const file = p != null ? allowed(s.meta, s.getEvents(), p) : path.resolve(s.meta.cwd, url.searchParams.get('name') ?? '')
    if (!file || (p == null && (!file.startsWith(path.resolve(s.meta.cwd) + path.sep) || isSecret(file))) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'No such file')
    const kind = mediaKind(file)
    const type = kind === 'file' ? (isText(file) ? 'text/plain; charset=utf-8' : typeOf(file)) : mediaType(file)
    const csp = kind === 'pdf' ? null : kind === 'page' && url.searchParams.get('run') === '1' ? 'sandbox allow-scripts allow-popups' : 'sandbox'
    return sendFile(req, res, file, fs.statSync(file).size, {
      'content-type': type.startsWith('text/') && !type.includes('charset') ? `${type}; charset=utf-8` : type,
      ...(csp ? { 'content-security-policy': csp } : {}), 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'accept-ranges': 'bytes',
      ...(type === 'application/octet-stream' ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}` } : {}),
    })
  }
  // Before a message from another machine (server/remotemail.ts): may it go in without the
  // sender's user's OK? No text comes with this. The name only to a caller that sees the session.
  if (b === 'inbox' && method === 'GET') {
    const caller = callerOf(req.headers)
    if (!who.remote || !who.machine || caller?.kind !== 'machine') throw new HttpError(403, 'Only another of your machines asks this')
    const sees = !!levelIn(who, s.meta.workspace)
    return send(res, 200, { may: mayWrite(who, s.meta, `${caller.name}~${url.searchParams.get('from') ?? ''}`), ...(sees ? { title: s.meta.title } : {}), ...(s.meta.archived ? { archived: true } : {}) })
  }
  // The last turns as text, for read_session on another of your machines (server/remotemail.ts):
  // checkApi lets a caller in only when this machine shares the session's workspace with it.
  if (b === 'digest' && method === 'GET') {
    const turns = Math.max(1, Number(url.searchParams.get('turns')) || 1), max = Math.min(Number(url.searchParams.get('max')) || 3000, 20000)
    return send(res, 200, { title: s.meta.title, text: s.digest(max, turns) })
  }
  if (b === 'notes' && !c && method === 'GET') return send(res, 200, { path: notesPath(s.meta), text: readNotes(s.meta) })
  if (b === 'autopilot' && method === 'DELETE') { endAutopilot(s, 'you turned it off'); return send(res, 200, s.meta) }
  if (method !== 'POST') throw notFound()
  const body = await json(req)
  // A message you send to an archived session takes it out of the archive.
  const fresh = (update: boolean) => {
    const why = startFresh(s, update, () => { flushMail(s); flushPictures(s); taskTurn(s); autopilotTurn(s, false) })
    if (why) throw new HttpError(409, why)
    reopen(s)
    return send(res, 200, { ok: true })
  }
  // During a fresh start, what you send waits for the new conversation.
  if (['send', 'command', 'continue', 'rewind', 'mail', 'autopilot'].includes(b)) await freshDone(id)
  const reopen = (s: Session) => { if (s.meta.archived) { s.meta.archived = false; metaChanged() } }
  switch (b) {
    case 'send': {
      let p: Part[] = Array.isArray(body.parts) ? body.parts : []
      // An item marked critical needs a comment with text, or Done, before anything goes (a page with old code may not check).
      const missing = criticalUnanswered(s.getEvents(), p)
      if (missing.length) throw new HttpError(409, `Comment on the critical item first: "${missing[0].label.slice(0, 80)}"`)
      // The page opens its dialog for this command; this is for a page with old code, and for scripts.
      if (slashCommand(p) === '/freshen') return fresh(true)
      // Messages from other sessions that wait (for the end of the turn, an item marked critical,
      // or a child's next step) go in with this one. A slash command has to be the whole message.
      // With no parts of your own, Send sends only them.
      const mine = p.length > 0
      if (!slashCommand(p)) p = [...p, ...takeMail(s, true)]
      if (!p.length) throw new HttpError(400, 'Nothing to send')
      reopen(s)
      const h = hiddenFor(s, p)
      const via = who.remote ? { via: who.via } : {}
      const from = mine ? {} : { from: 'mail' }
      // seq: the page counts the message as sent until its events have it (web/src/store.ts sentEventsOf).
      const seq = s.send(p, { ...h, ...via, ...from })
      recordReplies(s.meta.id, p, seq)
      if (mine) userWrote(s)
      return send(res, 200, { ok: true, seq })
    }
    // Allow on the notice that claude would not resume a session that another account started.
    case 'allow-account-switch': {
      s.allowAccountSwitch((p) => hiddenFor(s, p))
      reopen(s)
      userWrote(s)
      return send(res, 200, { ok: true })
    }
    // Continue on a notice of a turn that stopped before its end.
    case 'continue': {
      const cut = s.getEvents().findLast((e) => e.t === 'notice' && e.cut)
      const text = cut?.t === 'notice' ? cut.text : ''
      continueCut(s, text.includes(' during ') ? text.split(' during ')[0] : text ? 'The Claude process stopped' : undefined)
      reopen(s)
      userWrote(s)
      return send(res, 200, { ok: true })
    }
    // Your OK for a message another session sent, held past the limit, to an archived session or
    // to an expired cache; or send: false to drop it. note: your words to the sender of one of the last two.
    // text: new text for a message that waits; now: it goes into the session's turn now.
    case 'mail':
      try {
        if (typeof body.text === 'string') userEdit(s, String(c), body.text)
        else if (body.now === true) userNow(s, String(c))
        else release(s, String(c), body.send !== false, String(body.note ?? ''))
      } catch (e) { throw new HttpError(404, (e as Error).message) }
      return send(res, 200, { ok: true })
    // A message from a session on another of your machines (server/remotemail.ts). Only a machine
    // sends it. It is from "<machine>~<id>", with the machine's name as the hub says it, so the
    // receiver can answer. It goes in when this machine lets that one write in the session's
    // workspace, when the session has a channel to the sender, or when you said yes to it in the
    // sender's session (approved). checkApi lets it through to here for that.
    case 'inbox': {
      const caller = callerOf(req.headers)
      if (!who.remote || !who.machine || caller?.kind !== 'machine') throw new HttpError(403, 'Only another of your machines sends messages here')
      if (!/^[\w-]{1,40}$/.test(String(body.from ?? ''))) throw new HttpError(400, 'from must be a session id')
      const from = `${caller.name}~${body.from}`
      if (!mayWrite(who, s.meta, from) && body.approved !== true) throw new HttpError(403, `${remoteName()} does not let ${caller.name} write there without the user's OK on ${caller.name}`)
      const r = body.replyTo && typeof body.replyTo.id === 'string' ? { id: String(body.replyTo.id).slice(0, 40), text: String(body.replyTo.text ?? '').slice(0, 400) } : undefined
      try {
        const text = postRemote(s, from, String(body.title ?? '').slice(0, 200), String(body.text ?? ''), { machine: { name: caller.name, key: caller.id }, reopen: body.approved === true && body.reopen === true, replyTo: r, files: fromBody(body.files) })
        return send(res, 200, { text })
      } catch (e) { throw new HttpError(409, (e as Error).message) }
    }
    // Your answer to this session's message to another machine: once, session, all, or no.
    case 'outbox': {
      const choice = ['once', 'session', 'all', 'no'].includes(body.choice) ? body.choice : 'no'
      try { await decideRemote(s, String(c), choice, String(body.note ?? '')) } catch (e) { throw new HttpError(404, (e as Error).message) }
      return send(res, 200, { ok: true })
    }
    // Your star on an app. Not in 'app': an older Codinger there takes a body it does not know as your Close.
    case 'app-star':
      if (typeof body.on !== 'boolean') throw new HttpError(400, 'on must be true or false')
      try { starApp(s.meta, String(c), body.on) } catch (e) { throw new HttpError(404, (e as Error).message) }
      return send(res, 200, { ok: true })
    // Your Open or Do not open on a local app (open_app), or your Close on an open one. start: run its
    // start command, which you allowed with your Open. stop, restart: its program.
    // reopen: your Open on a closed one.
    case 'app':
      if (typeof body.archive === 'boolean') {
        try { archiveApp(s.meta, String(c), body.archive) } catch (e) { throw new HttpError(404, (e as Error).message) }
        return send(res, 200, { ok: true })
      }
      const act = body.start === true ? startApp : body.stop === true ? stopApp : body.restart === true ? restartApp : body.reopen === true ? reopenApp : null
      if (act) {
        const app = appFor(s.meta, String(c), who, act === reopenApp ? 'closed' : 'open')
        try { return send(res, 200, await act(s.meta, app)) } catch (e) { throw new HttpError(400, (e as Error).message) }
      }
      if (body.encryptedOnly === false && s.meta.apps?.find((x) => x.id === c)?.encryptedOnly && !mayE2e(req.headers, who)) throw new HttpError(403, 'Take “encrypted only” off on the machine itself, or in a paired browser')
      try { answerApp(s.meta, String(c), body.open === true, { encryptedOnly: typeof body.encryptedOnly === 'boolean' ? body.encryptedOnly : undefined, note: String(body.note ?? '') }) } catch (e) { throw new HttpError(400, (e as Error).message) }
      return send(res, 200, { ok: true })
    // Your answer on a request for the user's Chrome (use_chrome), or with no request: on or off, from the menu.
    case 'chrome':
      try { if (c) answerChrome(s.meta, c, body.yes === true, String(body.note ?? '')); else setChrome(s.meta, body.on === true) } catch (e) { throw new HttpError(400, (e as Error).message) }
      return send(res, 200, { ok: true })
    // Your answer to what this session asked for with hub_encryption.
    case 'encryption':
      if (!mayE2e(req.headers, who)) throw new HttpError(403, 'Answer this on the machine itself, or in a paired browser')
      try { answerE2e(s.meta, String(c), body.yes === true, String(body.note ?? '')) } catch (e) { throw new HttpError(400, (e as Error).message) }
      artifactsChanged(); metaChanged()
      return send(res, 200, { ok: true })
    // Your Start (start: true) or Do not start on a session that this session asked to start
    // (start_session). note: your words to this session.
    case 'start':
      try { await decideStart(s, String(c), body.start === true, String(body.note ?? '')) } catch (e) { throw e instanceof HttpError ? e : new HttpError(404, (e as Error).message) }
      return send(res, 200, { ok: true })
    case 'rewind': {
      // Delete from a message on; with parts, send them in its place (an edit).
      try { s.rewind(Number(body.seq)) } catch (e) { throw new HttpError(400, (e as Error).message) }
      const p: Part[] = Array.isArray(body.parts) ? body.parts : []
      if (p.length) { reopen(s); s.send(p, { ...hiddenFor(s, p), ...(who.remote ? { via: who.via } : {}) }) }
      return send(res, 200, { ok: true })
    }
    case 'run': {
      // A command Claude asked you to run, opened in a new Terminal window in the session's
      // directory. A .command file opens in the default terminal app and needs no Automation permission.
      const cmd = String(body.command ?? '').trim()
      if (!cmd) throw new HttpError(400, 'No command')
      if (process.platform === 'win32') return send(res, 200, { token: runWindows(s.meta.id, s.meta.cwd, cmd) })
      if (process.platform !== 'darwin') throw new HttpError(400, 'Run in Terminal is macOS and Windows only')
      // `script` keeps the terminal interactive and records what the command prints; when the
      // command ends, the script reports its exit code back, and the result goes to the item.
      const token = randomUUID().slice(0, 12)
      const file = path.join(os.tmpdir(), `codinger-${token}.command`)
      const log = path.join(os.tmpdir(), `codinger-${token}.log`)
      const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`
      const closer = path.join(os.tmpdir(), `codinger-${token}-close.sh`)
      fs.writeFileSync(closer, CLOSER, { mode: 0o755 })
      runs.set(token, { sid: s.meta.id, log })
      fs.writeFileSync(file, [
        '#!/bin/sh', 'rm -f "$0"', `cd ${q(s.meta.cwd)} || exit 1`,
        `cat <<'CODINGER_CMD'`, `$ ${cmd}`, 'CODINGER_CMD',
        `script -q ${q(log)} /bin/sh -c ${q(cmd)}`, 'code=$?',
        `curl -s -m 5 -X POST "http://127.0.0.1:${PORT}/api/runs/${token}?code=$code" >/dev/null 2>&1`,
        // On success the window closes itself a moment after the shell ends (found by its tty);
        // on failure it stays, so you can read what went wrong.
        'if [ $code -eq 0 ]; then', '  echo; echo "Done. This window closes."',
        `  nohup sh ${q(closer)} "$(tty)" >/dev/null 2>&1 &`, `else rm -f ${q(closer)}`, 'fi',
        'exit $code', '',
      ].join('\n'), { mode: 0o755 })
      execFile('open', [file], (err) => { if (err) console.error('open', err.message) })
      return send(res, 200, { token })
    }
    case 'command':
      if (!/^\/[\w:.-]+/.test(body.cmd ?? '')) throw new HttpError(400, 'Not a slash command')
      s.command(body.cmd)
      return send(res, 200, { ok: true })
    case 'mcp': {
      // Turn one of your MCP servers on or off in a session that started with them off.
      const m = s.meta
      if (!m.mcp) throw new HttpError(400, 'This session started with all your MCP servers on')
      const name = String(body.name ?? '')
      m.mcp.on = body.on ? [...new Set([...m.mcp.on, name])] : m.mcp.on.filter((n) => n !== name)
      s.setMcp(serversOn(m))
      metaChanged()
      return send(res, 200, { on: m.mcp.on })
    }
    case 'notes': {
      // Write the notes now; keep-warm on again; or a new session that starts from them.
      if (c === 'keep-warm') { resumeKeepWarm(s.meta); return send(res, 200, { ok: true }) }
      // fresh: a new conversation in this session (server/fresh.ts); asIs: without a notes call first.
      if (c === 'fresh') return fresh(body.asIs !== true)
      if (c === 'continue') {
        if (!readNotes(s.meta)) throw new HttpError(400, 'This session has no notes yet')
        const n = createSession({ cwd: s.meta.cwd, title: `${s.meta.title} (continued)`, provider: s.meta.provider, model: s.meta.model, effort: s.meta.effort, permissionMode: s.meta.permissionMode, flags: s.meta.flags, parentId: s.meta.parentId, group: s.meta.group, workspace: s.meta.workspace })
        return send(res, 200, { meta: n.meta, text: `Read \`${notesFile(s.meta.id)}\`: notes from an earlier session. Continue the work from there.` })
      }
      const err = notesNow(s, !!body.force)
      if (err) throw new HttpError(err === 'cold' ? 409 : 400, err === 'cold' ? 'The prompt cache has expired or is about to' : err)
      return send(res, 200, { ok: true })
    }
    case 'interrupt': if (cancelFresh(s)) return send(res, 200, { ok: true }); endAutopilot(s, 'you stopped it'); s.interrupt(); return send(res, 200, { ok: true })
    // The system prompt changed elsewhere: take the new one now (update), or ignore it (ignore):
    // the session gets it at its next start after the cache expired (Session.promptFile).
    case 'prompt': {
      if (body.ignore) { s.meta.promptBase = promptHash(promptOf(s.meta)); s.meta.promptChanged = undefined; metaChanged() }
      else s.renewPrompt()
      return send(res, 200, { ok: true })
    }
    case 'autopilot': {
      // Start, or start again with a new goal and budget. A session between turns goes on now.
      if (s.meta.kind !== 'worker') throw new HttpError(400, 'Only a worker session can run on autopilot')
      if (!String(body.goal ?? '').trim() && !s.getEvents().some((e) => e.t === 'user')) throw new HttpError(400, 'Give a goal: this session has no task yet')
      try { s.meta.autopilot = startAutopilot(s.meta, body, usageFor(s.meta)) } catch (e) { throw new HttpError(400, (e as Error).message) }
      metaChanged()
      if (!busy(s)) goOn(s)
      return send(res, 200, s.meta)
    }
    case 'share':
      s.meta.share = await publishShare(s.meta, s.getEvents(), settings, shareOpts(body))
      metaChanged()
      return send(res, 200, s.meta)
    // The session's critter as a PNG, for its push notifications (web/src/critterIcon.tsx).
    case 'icon':
      if (!setIcon(s.meta.id, String(body.png ?? ''))) throw new HttpError(400, 'A PNG data URL of at most 2600 characters')
      return send(res, 200, { ok: true })
    case 'seen': s.markSeen(); return send(res, 200, { ok: true })
    case 'unread': s.markUnread(); return send(res, 200, { ok: true })
    case 'permission':
      s.answerPermission(String(body.requestId), body.decision, body.message)
      return send(res, 200, { ok: true })
  }
  throw notFound()
}

const server = http.createServer(async (req, res) => {
  try {
    if (!localHost(req) || !localOrigin(req)) throw new HttpError(403, 'Codinger only answers requests from its own page')
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    // Through web.codinger.app: never the agents' MCP tools, and never on to your other machines with
    // this machine's token (a caller would then act as this machine there).
    if (req.headers['x-codinger-remote'] && (url.pathname.startsWith('/mcp/') || url.pathname.startsWith('/api/remote/m/') || url.pathname.startsWith('/api/remote/machines') || url.pathname.startsWith('/api/remote/push/'))) throw new HttpError(403, 'Not through web.codinger.app')
    const guarded = req.method === 'POST' && url.pathname.startsWith(`/mcp/${MCP_TOKEN}/guard/`) && url.pathname.split('/').pop()
    if (guarded) {
      const closed = [...sessions.values()].filter((s) => s.meta.kind === 'worker' && !readsFreely(guarded, s.meta)).map((s) => ({ id: s.meta.id, csids: conversationsOf(s.meta), title: s.meta.title }))
      const why = readRefusal(await json(req), closed, DATA)
      return send(res, 200, why ? deny(why) : {})
    }
    const look = url.pathname.startsWith(`/mcp/${MCP_TOKEN}/look/`) && url.pathname.split('/').pop()
    if (look && sessions.has(look)) return await handleMcp(req, res, [lookTool(look), titleTool(look), claimTool(look), ...(providerOf(get(look).meta) === 'claude' ? [mcpTool(look)] : []), chromeTool(look), artifactTool(look), picturesTool(look), fileTool(look), boardTool(look), e2eTool(look), appTool(look), ...(settings.estimates !== false ? [spendTool(look), ...estimateTools(look, () => get(look).meta, () => get(look).getEvents())] : []), ...taskTools(look), ...mailTools(look), ...workspaceTools(look)])
    // The web UI asks this first; here it is a machine's own page.
    if (url.pathname === '/_remote/whoami') return send(res, 200, { web: false })
    // A page of another machine's app or artifact shows only at an address of its own (server/apps.ts, doorTo):
    // here its scripts would run as Codinger's page.
    if (/^\/api\/remote\/m\/[^/]+\/+api\/+app(\/|$)/.test(url.pathname)) throw new HttpError(404, 'Not found')
    if (url.pathname.startsWith('/api/remote/m/') || url.pathname.startsWith('/api/remote/machines') || /^\/api\/remote\/push\/(key|subscribe|unsubscribe)$/.test(url.pathname)) return await remoteProxy(req, res, url)
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    if (vite) return vite.middlewares(req, res)
    serveStatic(url.pathname, res, req.headers['x-codinger-remote'] ? `/m/${remoteName()}` : '')
  } catch (e) {
    const status = e instanceof HttpError || e instanceof Denied || e instanceof AppError ? e.status : 500
    if (status === 500) console.error(e)
    const message = e instanceof Error ? e.message : String(e)
    if (!res.headersSent) { if (req.url?.startsWith(APP_PATH)) appFail(res, status, message); else send(res, status, { error: message }) }
  }
})

const DIST = path.join(ROOT, 'dist')
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }
// base: where the browser sees this machine's files, when the hub passes its page through
// (/m/<name>, vite.config.ts): the page's root paths go under it, and so do its scripts' loads.
function serveStatic(p: string, res: http.ServerResponse, base = '') {
  let file = path.join(DIST, path.normalize(p).replace(/^(\.\.[/\\])+/, ''))
  const missing = !file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()
  // A build since the page loaded removed its old files: a 404, not the page, which no import can use.
  if (missing && p.startsWith('/assets/')) { res.writeHead(404).end(); return }
  if (missing) file = path.join(DIST, 'index.html')
  if (!fs.existsSync(file)) { res.writeHead(500).end('Run `npm run build` first, or start with --dev.'); return }
  const type = TYPES[path.extname(file)] ?? 'application/octet-stream'
  if (base && type === 'text/html') {
    const html = fs.readFileSync(file, 'utf8').replaceAll('"/assets/', `"${base}/assets/`).replace('<head>', `<head><script>window.__base=${JSON.stringify(base + '/')}</script>`)
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(html)
    return
  }
  res.writeHead(200, { 'content-type': type })
  fs.createReadStream(file).pipe(res)
}

// ---- websocket --------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true })
sharingDeps({ session: (id) => sessions.get(id)?.meta, workspaces: () => settings.workspaces ?? [], tasks: allTasks, sessions: metas, sealed: (name) => !!listArtifacts().find((x) => x.name === name)?.encryptedOnly })
// New sharing: each caller's page connects again, and gets what it may see now.
onSharingChange(() => { for (const [ws, who] of sockets) if (who.remote) ws.close(1012, 'Sharing changed') })
server.on('upgrade', (req, socket, head) => {
  if (req.url?.startsWith('/api/remote/m/')) {
    if (!localHost(req) || !localOrigin(req) || req.headers['x-codinger-remote']) { socket.destroy(); return }
    return void remoteUpgrade(req, socket, head)
  }
  if (req.url !== '/ws') return // Vite's HMR socket has its own listener
  if (!localHost(req) || !localOrigin(req)) { socket.destroy(); return }
  const who = whoIs(req.headers)
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.set(ws, who)
    const e2e = mayE2e(req.headers, who)
    if (e2e) e2eSockets.add(ws)
    ws.on('close', () => { sockets.delete(ws); e2eSockets.delete(ws) })
    ws.on('message', (d) => { try { if (JSON.parse(String(d))?.type === 'patch') patchSockets.add(ws) } catch { /* not ours */ } })
    // A caller with nothing shared gets its hello (so its page can say so), and nothing more.
    const out = (m: ServerMsg) => { const f = filterMsg(who, m); if (f) ws.send(JSON.stringify(f)) }
    out({ type: 'hello', sessions: metas().map(listMeta), settings, usage, platform: process.platform, home: os.homedir(), auth: authState(), stale, staleAt, update: updateStatus(), remote: remoteStatus(), device: deviceType(), e2e: { level: e2eLevel(), encrypted: !!req.headers[TUNNEL_HEADER] }, ...(accessNote(who) ? { access: accessNote(who) } : {}) })
    if (who.remote && !who.access) { sockets.delete(ws); return }
    if (e2e) ws.send(JSON.stringify({ type: 'e2e', e2e: e2eState() } satisfies ServerMsg))
    out({ type: 'tasks', tasks: allTasks() })
    out(artifactsMsg())
  })
})

let vite: { middlewares: (req: http.IncomingMessage, res: http.ServerResponse) => void } | null = null
if (DEV) {
  const { createServer } = await import('vite')
  vite = await createServer({
    configFile: path.join(ROOT, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  })
}

// A missing or expired login starts a sign-in; once signed in, what failed goes again.
// Files whose history is kept: the notes every session reads, and any you add in Settings.
const BUILT_IN = () => [AGENTS_FILE, BASE_PROMPT_FILE, path.join(os.homedir(), '.claude', 'CLAUDE.md')]
// A file, or the part that the request asks for: video and audio ask for parts (Safari plays
// nothing without them), and the Files pane asks for the first part of a long text file. An
// open-ended part is at most MEDIA_PART: through web.codinger.app, a whole answer is one WebSocket message.
function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, size: number, head: Record<string, string>) {
  const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
  if (r && (r[1] || r[2])) {
    const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]))
    const end = Math.min(r[1] && r[2] ? Number(r[2]) : size - 1, size - 1, start + MEDIA_PART - 1)
    if (start > end || start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return }
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 })
    fs.createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { ...head, 'content-length': size })
  fs.createReadStream(file).pipe(res)
}

const trackedFiles = () => [...new Set([...BUILT_IN(), ...(settings.trackedFiles ?? [])])]
initFileHistory({
  files: trackedFiles,
  sessions: () => [...sessions.values()].map((s) => ({
    sid: s.meta.id, title: s.meta.title, csids: conversationsOf(s.meta),
    seqOf: (toolUseId: string) => s.getEvents().find((e) => e.t === 'assistant' && e.blocks.some((b) => b.type === 'tool_use' && b.id === toolUseId))?.seq ?? null,
  })),
  changed: (p) => broadcast({ type: 'file', path: p }),
})

initAuth({
  change: (auth) => broadcast({ type: 'auth', auth }),
  signedIn: () => { for (const s of sessions.values()) s.retryAfterSignIn((p) => hiddenFor(s, p)) },
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Codinger on http://localhost:${PORT}${DEV ? ' (dev)' : ''}`)
  startRemote(PORT, artifactsPort, (remote) => broadcast({ type: 'remote', remote }), broadcastE2e)
  startUpdates({ root: ROOT, mode: () => settings.autoUpdate ?? 'ask', busy: () => [...sessions.values()].some(busy), restart, onChange: (update) => broadcast({ type: 'update', update }) })
  findDevice((device) => broadcast({ type: 'device', device }))
  void backfillActive((sid) => { const s = sessions.get(sid); return s && conversationsOf(s.meta) }).catch(() => {})
})

// ---- restarting itself --------------------------------------------------------
// When the server's own code on disk is newer than this process, the page offers
// a restart: a new server starts detached (its log in ~/.codinger/server.log) as
// soon as this one has let go of the port. Busy sessions keep running (server/proc.ts).
const STARTED = Date.now()
function codeTime(): number {
  let t = 0
  for (const d of ['server', 'shared']) for (const f of fs.readdirSync(path.join(ROOT, d))) {
    if (f.endsWith('.ts')) t = Math.max(t, fs.statSync(path.join(ROOT, d, f)).mtimeMs)
  }
  return Math.max(t, fs.statSync(path.join(ROOT, 'package.json')).mtimeMs)
}
let stale = false
let staleAt = 0  // the time of the newest code: a newer change shows a hidden banner again
setInterval(() => {
  let t = staleAt
  try { t = codeTime() } catch { /* a file mid-save */ }
  const now = t > STARTED
  if (now !== stale || (now && t !== staleAt)) { stale = now; staleAt = now ? t : 0; broadcast({ type: 'stale', stale, staleAt }) }
}, 5000).unref()

function restart() {
  if (process.platform === 'win32') return restartWindows()
  const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`
  const log = q(path.join(DATA, 'server.log'))
  // The built UI is rebuilt first when not serving it through Vite.
  const cmd = `sleep 1; ${DEV ? '' : `npx vite build >> ${log} 2>&1 && `}exec ${[process.execPath, ...process.argv.slice(1)].map(q).join(' ')} >> ${log} 2>&1`
  spawn('sh', ['-c', cmd], { cwd: process.cwd(), env: process.env, detached: true, stdio: 'ignore' }).unref()
  shutdown()
}

// No sh on Windows: a small node process waits for this one to go, then starts the new one.
function restartWindows() {
  const args = [path.join(DATA, 'server.log'), DEV, process.cwd(), process.execPath, ...process.argv.slice(1)]
  spawn(process.execPath, [path.join(ROOT, 'server', 'restart-windows.ts'), JSON.stringify(args)], { cwd: process.cwd(), env: process.env, detached: true, windowsHide: true, stdio: 'ignore' }).unref()
  shutdown()
}

function shutdown() {
  for (const s of sessions.values()) s.handoff()
  saveSessions(metas)
  setTimeout(() => process.exit(0), 300)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

function plural(n: number, word: string) { return `${n} ${word}${n === 1 ? '' : 's'}` }
