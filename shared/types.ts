import type { Keymap } from './keymap.ts'
import type { LocalApp } from './apps.ts'
import type { E2eLevel, E2eNote, E2eState } from './e2e.ts'
import type { ProviderId } from './providers.ts'
// Everything the server and the browser both speak. The server keeps one
// append-only event log per session; the browser folds it into a transcript.

import type { PreviewMode } from './linkpreview.ts'
import type { Look } from './looks.ts'
import type { Board, BoardReplyPart } from './board.ts'
import type { Appearance } from './appearance.ts'
import type { Artifact, PreviewTarget, ProlificaState } from './artifacts.ts'
import type { UpdateMode, UpdateStatus } from './update.ts'
import type { Published } from './share.ts'
import type { EmojiUse, SessionEmoji } from './emoji.ts'
import type { FileVerdict, LineComment } from './review.ts'
import type { Workspace, WsState } from './workspaces.ts'

export type Status =
  | 'new'        // never sent anything
  | 'working'    // a turn is in flight
  | 'permission' // blocked on you approving a tool call
  | 'asking'     // finished, and left questions for you
  | 'waiting'    // finished, and you haven't looked yet
  | 'idle'       // finished, seen
  | 'error'

export type PermissionMode = 'auto' | 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'

// type: Claude Code's task_type (local_agent, local_bash, monitor_mcp, local_workflow, remote_agent …);
// label: its description; agent: a subagent's type; since: when it started (ms).
export type BgTask = { id: string; type: string; label: string; agent?: string; since: number }
// What a subagent did (server/subagent.ts): its text and its tool calls, in order.
export type AgentStep = { type: 'text'; text: string } | { type: 'tool'; id: string; name: string; input: unknown; result?: string; isError?: boolean }
export type AgentActivity = { steps: AgentStep[]; finished: boolean | null }

export type SessionMeta = {
  id: string
  kind: 'worker'
  // Only for a caller through web.codinger.app that can read this session's workspace and not
  // use it (server/sharing.ts): the page shows no box for messages.
  readOnly?: boolean
  title: string
  cwd: string
  parentId: string | null
  // The agent CLI it runs on (shared/providers.ts); none: Claude Code.
  provider?: ProviderId
  model: string | null
  // How hard it thinks (low … max), as its agent CLI names the level; none: the CLI's default.
  effort?: string
  permissionMode: PermissionMode
  // You allowed this session to go on with the account signed in now, not the one it started on.
  allowAccountSwitch?: boolean
  flags?: string[]        // extra Claude Code flags it starts with (shared/flags.ts)
  claudeSessionId: string
  started: boolean        // the claude session exists on disk, so we --resume it
  createdAt: number
  lastActivity: number
  status: Status
  running: boolean        // a claude process is alive for it right now
  unread: boolean
  unreadAt?: number       // while unread: the seq of the first result you have not seen
  compacting: boolean
  startingFresh?: boolean // a fresh start from the notes writes them now (server/fresh.ts)
  // Claude Code's work in the background (an Agent or Bash call with run_in_background, a subagent
  // that SendMessage resumed, a Monitor): the live tasks, from background_tasks_changed. When one
  // ends, the agent gets a turn. None: no such task, or the process does not run.
  background?: BgTask[]
  context: { used: number; window: number }
  pendingAsks: number
  pendingCritical?: number   // of pendingAsks: the items marked critical
  pendingReviews?: number    // of pendingAsks: the reviews the agent asked for (<review>)
  // For the blockers popup (web/src/components/Blockers.tsx), which lists them over all sessions:
  // the open items marked critical, keyed "<seq>.<block>:<id>" as the page keys them; and the tool
  // calls that wait for your Allow or Deny. detail: the command, the file, the URL, or the input as
  // JSON, cut to 2000 characters. criticalTold: the critical items its parent heard of (server/mail.ts).
  criticalItems?: { key: string; label: string }[]
  pendingPermissions?: { requestId: string; toolName: string; detail: string; description?: string; canAlways: boolean; ts: number }[]
  criticalTold?: string[]
  lastText: string        // the tail of the last thing Claude said, for overviews
  // An archived session as the hello message sends it: without the fields that only its open view
  // uses (server/index.ts, listMeta). The page loads the rest when it opens it (store.ts, fullMeta).
  slim?: true
  error: string | null
  archived: boolean
  starred?: boolean       // you starred it: its critter has a yellow aura
  look?: Look             // what its critter wears; Claude picks it (shared/looks.ts)
  titleByUser?: boolean   // you named it at some point
  // Claude renamed a session you had named: your name, to undo to; and a name of Claude's you undid.
  titleBefore?: string
  titleUndone?: string
  order?: number          // its place among its siblings in the sidebar, once dragged there
  group?: string          // the sidebar group you put it in (Settings.groups); a child starts in its parent's
  workspace?: string      // its workspace (shared/workspaces.ts); none: main. A child starts in its parent's
  // The prompt cache: when the last API call started (at the latest), and its TTL (ms). See shared/cache.ts.
  cache?: { at: number; ttl: number }
  notes?: NotesState
  // What its API calls cost (notes and keep-warm included), in dollars at API prices,
  // each priced when it was made (shared/prices.ts); since: when Codinger began to count.
  // keep: the part notes and keep-warm calls cost; hours: [hour start, dollars] for the last 7 days.
  spend?: { usd: number; since: number; keep?: number; hours?: [number, number][] }
  // A session on another agent CLI: the tokens its turns used, as the CLI reports them (Codinger has
  // no prices for those models, so no dollars). input: not from the cache; read: from the cache;
  // reasoning: part of output. mark: the thread's total the CLI reported last (Codex counts per thread), and thread: that thread.
  tokens?: AgentTokens & { since: number; mark?: AgentTokens; thread?: string }
  // The first API call's prompt: Claude Code's system prompt and tools, and how much of
  // it other sessions had already cached. What a new session would start from.
  base?: { total: number; read: number }
  // Started with your MCP servers off (server/mcpservers.ts); on: the ones turned on since;
  // missing: a server Claude asked for that Codinger doesn't know, until you press Refresh.
  mcp?: { strict: true; on: string[]; missing?: string }
  // chrome: Claude in Chrome was turned on after the start (server/chrome.ts); chromeAsks: the agent's requests for it.
  chrome?: boolean
  chromeAsks?: ChromeAsk[]
  // The model it will probably run, until Claude Code reports the real one into model.
  expectedModel?: string
  // A hash of the system prompt Codinger built when this session took its prompt, or when you
  // chose to ignore a change (server/session.ts). promptChanged: Codinger builds another one now.
  promptBase?: string
  promptChanged?: boolean
  // An agent CLI that takes no system prompt (Copilot, Gemini CLI) gets Codinger's instructions in
  // a message (server/acp.ts): a hash of the ones it got last, so it gets them again only when they change.
  promptSent?: string
  // Set by a rewind: the next start resumes claudeSessionId cut at this entry, as a fork.
  resumeAt?: string | null
  autopilot?: Autopilot
  // Messages between sessions (server/mail.ts). mailFilter: who else may send to it (unset: every
  // session; set_inbox narrows it); its parent and children always may. mail: messages waiting
  // to go in (it is mid-turn, or held for your OK).
  // mailRun: messages in a row from each sender since you last wrote in either session.
  // parentWaits: its parent sent it work, so the parent hears when it next goes idle.
  mailFilter?: MailFilter
  mail?: Mail[]
  mailRun?: Record<string, number>
  // Requests for pictures of a published artifact that wait for the end of its turn (askPictures).
  pictures?: string[]
  // sendAnswers: what became of this session's messages that waited for your OK, by mail id:
  // true when it went (your yes, or the receiver's cache got warm again), false after your no.
  sendAnswers?: Record<string, boolean>
  // starts: the sessions it asked to start that are not its children (start_session): each
  // waits for your Start or Do not start, then keeps what became of it (the latest 50 answered).
  starts?: StartAsk[]
  // channels: sessions on your other machines ("<machine>~<id>") that may write to it whatever this
  // machine shares with theirs: the ones it wrote to (server/remotemail.ts). The latest 50.
  // outbox: its messages to sessions on other machines that wait for your OK, here, before they go.
  // remoteMailOk: you let it send them without asking.
  channels?: string[]
  outbox?: OutMail[]
  remoteMailOk?: boolean
  parentWaits?: boolean
  // encryptedOnly: it goes only through connections that are encrypted end to end (server/e2etool.ts).
  // locked: this caller has none, so all that it gets is what the sidebar needs.
  // e2eAsks: what the agent asked for with hub_encryption. e2eTold: the level it heard of last.
  encryptedOnly?: boolean
  locked?: boolean
  e2eAsks?: E2eAsk[]
  // apps: the local ports it asked to open to you (open_app, server/apps.ts).
  apps?: LocalApp[]
  e2eTold?: E2eLevel
  share?: Published       // its transcript, published read-only (server/share.ts)
}

// none: only its parent and children (the default); only: those, and the sessions in ids.
export type MailFilter = { mode: 'any' | 'only' | 'none'; ids?: string[] }
// A message from one session to another. replyTo: the message it answers, and the start of
// its text. idle: Codinger's note that a child ended its turn. held: past the limit of
// messages in a row, it waits for your OK. reopens: held because the receiver is archived; your
// OK takes the receiver out of the archive. cold: held because the receiver's prompt cache
// expired and its context is large. decided: Codinger's note to the sender of such a
// message, with your answer. step: from a child to its parent, it waits for the
// child's next tool call or the end of its turn; endTurn: the child's turn ended after it.
// cross: held because the sender is in another workspace; your OK lets it go.
// machine: from a session on another machine: that machine's name, and its key in the sharing settings.
// read: not a message but the sender's request to read this session's last turns (read_session
// from another workspace). It never goes in here: your yes sends the transcript to the sender.
// files: copies of the files that came with it (MailFile).
// quiet: the sender asked for no note when it waits long; warned: the sender got that note already.
// waits: Codinger's note to a sender that its message waits long (as decided, but it waits for an
// expired cache). edited: when the sender (or you) last changed its text.
export type Mail = {
  id: string; from: string; title: string; text: string; ts: number; files?: MailFile[]
  replyTo?: { id: string; text: string }; idle?: boolean; held?: boolean; reopens?: boolean; cross?: boolean; cold?: boolean; decided?: boolean; step?: boolean; endTurn?: boolean
  quiet?: boolean; warned?: boolean; waits?: boolean; edited?: number
  read?: { turns: number; maxChars: number }
  machine?: { name: string; key: string }
}

// A message to a session on another of your machines that waits for your OK in the sender's
// session (server/remotemail.ts). to: "<machine>~<its id there>"; toTitle: its name there.
// reopens: the receiver is archived there, and your yes takes it out of the archive.
export type OutMail = { id: string; ts: number; to: string; toTitle?: string; text: string; reopens?: boolean; replyTo?: { id: string; text: string }; files?: MailFile[] }

// A file that came with a message from another session: its copy in the receiver's directory
// (server/mailfiles.ts). Until the message goes in, the copy waits in the data folder of the
// machine where the message waits.
export type MailFile = { name: string; path: string; size: number }

// What a session asked for with use_chrome (server/chrome.ts), and your answer.
export type ChromeAsk = { id: string; ts: number; reason: string; answer?: 'yes' | 'no' }

// A session that another session asks to start with start_session: not its child, at the top
// level of its workspace. It waits for your yes or no. started: the id of the session your yes
// started ("<machine>~<id>" on another machine); dropped: your no.
export type E2eAsk = { id: string; ts: number; what: 'enable' | 'session' | 'artifact'; artifact?: string; reason: string; answer?: 'yes' | 'no' }
export type StartAsk = {
  id: string; ts: number; title: string; prompt: string; cwd: string; provider: string
  model?: string | null; effort?: string | null; started?: string; dropped?: boolean
  browser?: boolean     // it starts with Claude in Chrome on (--chrome)
  machine?: string      // it starts on this other one of your machines, and cwd is a directory there
}

// Autopilot (server/autopilot.ts): after each turn Codinger tells Claude to go on, until the
// budget is spent or Claude stops. unit: dollars at API prices, or a share (0–1) of the 5-hour
// or weekly limit. from: the session's spend and the limit's share used when it started;
// used: the budget spent so far, in its unit; idle: turns in a row with no tool call.
export type BudgetUnit = 'usd' | 'fiveHour' | 'sevenDay'
export type Autopilot = {
  goal: string; unit: BudgetUnit; budget: number; used: number
  from: { usd: number; share?: number }; at: number; turns: number; idle: number
  ended?: { reason: string; at: number }
}

// Rolling notes on a session, and the keep-warm calls that keep its prompt cache
// alive while it waits for you (server/notes.ts).
export type NotesState = {
  at?: number              // when the notes file was last written
  upTo?: number            // the session's lastActivity that those notes cover
  running?: 'notes' | 'ping'
  quiet?: number           // the lastActivity this spell of quiet started at
  spent?: number           // dollars at API prices (shared/prices.ts) the calls cost in this spell
  calls?: number
  end?: { reason: string; at: number }  // keep-warm stopped for this spell; at: when the cache expires
  off?: string             // keep-warm stopped for this session until you turn it on again
  size?: number            // tokens in the notes, roughly
}

export type ImageRef = { url: string; mediaType: string }

// A quote's position inside one rendered message: per markdown block, the
// Marginer quote pieces (text runs + their occurrence numbers) in that block.
export type AnchorPiece = { block: number; quotes: string[]; nths: number[] }
export type Anchor = { msg: string; pieces: AnchorPiece[] }
// A place in an artifact's page (web/src/frame/notes.ts): an element, or text inside one.
// pid: the data-pid of the element, or of the nearest one around it; path: a CSS path from there
// (or from <body>) when the element has no data-pid of its own; tag: "svg rect", "div"...;
// label: what the element says (aria-label, data-label, or its text); text: selected text, and
// which occurrence of it in the element it is. v: an old version of the artifact; at: the time of
// the artifact's last change when the comment began (its highlight shows until the next change);
// latest: the artifact's newest version then (artifactWhere names it).
export type ArtifactAnchor = { artifact: string; v?: number; at?: number; latest?: number; pid?: string; path?: string; tag?: string; label?: string; text?: { quote: string; nth: number } }

// When you wrote a part (attention data, server/attention.ts): createdAt, when its draft began (for
// the composer's text: your first keystroke); editedAt, your last change to it. Times in ms; both
// optional (Settings.attention.parts off, or a page from before December 2026).
export type Stamps = { createdAt?: number; editedAt?: number }
type ItemRef = { key: string; label: string } & Stamps

export type Part = Stamps & (
  | { kind: 'text'; text: string; images?: ImageRef[] }
  // itemKey: the <consider> item this comment replies to ("<msg>:<id>").
  // whole: a reaction to a whole paragraph or list item.
  | { kind: 'note'; text: string; quote: string; anchor: Anchor; images?: ImageRef[]; itemKey?: string; whole?: boolean }
  // A comment on an element or text of an artifact in the preview pane.
  | { kind: 'artifact'; text: string; quote: string; anchor: ArtifactAnchor; images?: ImageRef[] }
  // draft: the answer to a <draft>, sent back as Claude wrote it or edited.
  | { kind: 'answer'; text: string; askKey: string; question: string; choices?: string[]; images?: ImageRef[]; draft?: 'same' | 'edited' }
  // Questions and items the user saw and set aside.
  | { kind: 'dismiss'; text: string; items: ItemRef[]; images?: ImageRef[] }
  // Questions and items still open when the user sent anyway: not set aside, only not answered yet.
  | { kind: 'pending'; text: string; items: { key: string; label: string }[]; images?: ImageRef[] }
  // Items the user marked done; `text` on one is a problem they hit doing it.
  // result: how a command the item asked for went.
  | { kind: 'done'; text: string; items: (ItemRef & { text?: string; result?: string; code?: number })[]; images?: ImageRef[] }
  // Verdicts on the agent's changes and comments on their lines (shared/review.ts).
  | { kind: 'review'; text: string; files: FileVerdict[]; comments: LineComment[]; images?: ImageRef[] }
  // A message from another session (see Mail); relation: what the sender is to this session.
  // The user's replies on the session's board (shared/board.ts); images: pasted in the replies.
  | { kind: 'board'; text: string; items: BoardReplyPart[]; images?: ImageRef[] }
  | { kind: 'mail'; text: string; id: string; from: string; title: string; relation?: 'parent' | 'child'; replyTo?: { id: string; text: string }; idle?: boolean; decided?: boolean; endTurn?: boolean; interrupt?: boolean; waits?: boolean; images?: ImageRef[]; files?: MailFile[] })

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: any }

type E<T extends string, B> = { seq: number; ts: number; t: T } & B

export type Event =
  // uuid: the id Claude Code gave the message in its transcript (we choose it);
  // csid: the Claude session it went to. A rewind cuts the transcript there.
  | E<'user', { parts: Part[]; from?: string; uuid?: string; csid?: string; tasks?: string[]; via?: string; seed?: boolean }>   // seed: it took the notes along, after a fresh start; tasks: ids of tasks whose end it tells of; via: the machine (or web.codinger.app) that sent it through the hub
  | E<'assistant', { msgId: string; blocks: Block[]; synthetic?: boolean }>
  | E<'tool_result', { toolUseId: string; text: string; isError: boolean }>
  | E<'permission', { requestId: string; toolName: string; input: any; description?: string; canAlways: boolean; toolUseId?: string }>
  | E<'permission_resolved', { requestId: string; resolution: 'allow' | 'always' | 'deny' | 'cancelled' }>
  | E<'notice', { text: string; level: 'info' | 'warn' | 'error'; task?: string; cut?: boolean; phoneAsk?: string; accountSwitch?: boolean; fresh?: { csid: string } }>   // fresh: a fresh start from the notes, with the id of the conversation before it (server/fresh.ts); task: the id of a task that ended; cut: a turn stopped before its end, which the page offers to continue; accountSwitch: claude would not resume a session of another account, and the page asks to allow it; phoneAsk: the question of an ask_user push, which the page shows as a question
  | E<'result', { durationMs: number; isError: boolean; text?: string }>

// Claude Code's login: 'pending' while `claude auth login` waits for you (url: its sign-in page).
export type AuthState = { state: 'ok' | 'needed' | 'pending' | 'failed'; url?: string; error?: string }
// Remote access through web.codinger.app (server/remote.ts). linked: it has its token;
// linking: waiting for you to approve the code on the web.
// What a machine shares with the page that asks through web.codinger.app, when that is not
// everything (shared/sharing.ts): nothing, or some workspaces; manage: it can change the machine's settings.
export type RemoteAccess = { level: 'none' | 'some'; manage: boolean }
export type RemoteStatus = { hub: string; name: string; label?: string; on: boolean; linked: boolean; connected: boolean; linking?: { code: string; url: string } }

// rate: how much of each window a dollar of spend (at API prices) uses, as server/meter.ts estimates it.
// overage: extra usage paid for the call that sent this report.
// noFiveHour: the plan has no 5-hour limit (server/meter.ts), so nothing shows a share of it.
export type Usage = { fiveHour?: number; sevenDay?: number; resetsAt?: number; status?: string; overage?: boolean; noFiveHour?: boolean; rate?: { fiveHour?: number; sevenDay?: number; pairs: number }; agents?: Partial<Record<ProviderId, AgentLimits>> }
// The tokens of an agent CLI's calls (server/agentusage.ts).
export type AgentTokens = { calls: number; input: number; read: number; write: number; output: number; reasoning: number }
// How much of another agent's plan limits the account used (0–1), as that CLI reports it (Codex
// account/rateLimits, `agy usage`). It counts every use of the account, not only Codinger's. at: when.
// month: a monthly quota (GitHub Copilot's). error: why Codinger could not read them (Copilot: gh is not signed in).
export type AgentLimits = { fiveHour?: number; sevenDay?: number; month?: number; resets?: { fiveHour?: number; sevenDay?: number; month?: number }; plan?: string; error?: string; at: number }
// trackedFiles: files whose history Codinger keeps, besides AGENTS.md and CLAUDE.md.
// selfRestart: offer to restart when Codinger's own code changes (for working on Codinger); off by default.
// resumeCut: a turn the server's stop cut short (a crash, a forced stop; not a restart, which keeps it
// running) goes on when the server starts again; off by default.
// appearance: unset until you pick one, which the first load asks you to do.
// groups: the sidebar's groups you made, top first. cacheGuard: tokens; see shared/cache.ts.
// notes, keepWarmHours, keepWarmMax, keepWarmUsage: see server/notes.ts.
// estimates: agents may estimate in agent time and dollars, and save each estimate with what the work took (server/estimates.ts); on by default.
// ownPrompt: new conversations use your system-prompt.md in place of Claude Code's default prompt (server/baseprompt.ts), when that file is there; on by default.
// plan: what you pay a month (yearly: you pay for a year, usd is that over 12), for the plan
// you confirmed it for. reviewSeen: the last weekly and monthly review you closed. See shared/costs.ts.
// A group is in one workspace (none: main).
export type SessionGroup = { id: string; name: string; workspace?: string }
export type Settings = {
  autoModeMigrated?: boolean; trackedFiles?: string[]; selfRestart?: boolean; resumeCut?: boolean
  appearance?: Appearance; groups?: SessionGroup[]; cacheGuard?: number
  // Your workspaces, in your order, and when you last changed the list (0: the first start made it). See shared/workspaces.ts.
  workspaces?: Workspace[]; workspacesAt?: number
  // For a caller through web.codinger.app that sees only some workspaces (server/sharing.ts): the
  // list has only those, so the page must not take it to your other machines.
  workspacesPartial?: boolean
  // Each workspace, field by field, with the time of its last change (shared/workspaces.ts WsState):
  // what the browser merges across your machines. `workspaces` is the list made from it.
  wsState?: WsState
  notes?: boolean; estimates?: boolean; ownPrompt?: boolean; keepWarmHours?: number; keepWarmMax?: number; keepWarmUsage?: number
  // Preview cards for links in messages (shared/linkpreview.ts): what they show (unset: text and
  // image), the hosts whose cards the page gets in advance (unset: PREFETCH_HOSTS), and the hosts
  // whose cards show no image, or no text (with neither, no card).
  linkPreviews?: PreviewMode; linkPrefetch?: string[]; linkNoImages?: string[]; linkNoText?: string[]
  extras?: Record<string, boolean>   // the extras that are on (server/extras.ts); unset: off
  // MCP servers: new sessions start with them off (default), except those always on;
  // Claude may turn one on itself (default) or must ask you.
  mcpStartOff?: boolean; mcpAlways?: string[]; mcpClaude?: boolean
  plan?: { tier: string; usd: number; yearly?: boolean }; reviewSeen?: { week?: string; month?: string }
  // What you pay a month for the other agents' plans (shared/agentplans.ts): plan, the plan name it is for.
  agentPlans?: Partial<Record<ProviderId, { plan: string; usd: number }>>
  autoUpdate?: UpdateMode   // updates from origin/main (server/update.ts); unset: ask
  keys?: Keymap             // the keys you changed (shared/keymap.ts)
  emoji?: EmojiUse          // the reaction emoji you use, to put first in the rows and the picker
  emojiSessions?: SessionEmoji  // the reaction emoji you use in each session, for a boost in that session
  emojiTone?: string        // the skin tone of reaction emoji (shared/emoji.ts TONES); unset or '': the default yellow
  emojiTones?: Record<string, string>  // the emoji with a tone of their own, in place of emojiTone; keys with no tone
  // The elements of attention data this machine keeps (server/attention.ts); only true: on (unset: off).
  attention?: Partial<Record<AttentionEl, boolean>>
  // Agents may send messages to sessions on your other machines without asking (server/remotemail.ts).
  remoteMailAll?: boolean
  // A parent's message with interrupt goes into its child's turn at once (server/mail.ts).
  // noInterrupts: you turned that off; interruptCritical: it goes in past an item marked critical.
  noInterrupts?: boolean; interruptCritical?: boolean
}
export type AttentionEl = 'parts' | 'views' | 'input' | 'reading'

export type ServerMsg =
  | { type: 'hello'; sessions: SessionMeta[]; settings: Settings; usage: Usage; platform: string; home: string; auth: AuthState; stale?: boolean; staleAt?: number; update?: UpdateStatus; remote?: RemoteStatus; device?: 'laptop' | 'desktop'; access?: RemoteAccess; e2e?: E2eNote }
  // The encryption settings (shared/e2e.ts), for the pages that may see them.
  | { type: 'e2e'; e2e: E2eState }
  // This machine takes only encrypted connections, and this one is not: nothing more comes.
  | { type: 'e2eRequired'; name: string }
  | { type: 'device'; device: 'laptop' | 'desktop' }
  | { type: 'remote'; remote: RemoteStatus }
  | { type: 'auth'; auth: AuthState }
  // The server's code on disk is newer than the running server.
  | { type: 'stale'; stale: boolean; staleAt?: number }
  | { type: 'update'; update: UpdateStatus }
  // A tracked file has a new version.
  | { type: 'file'; path: string }
  // An agent showed a markdown file (show_file): the page opens it as a document in the Files tab.
  | { type: 'showDoc'; sessionId: string; path: string; at: number }
  // A command run from a <run> block ended.
  | { type: 'run'; sessionId: string; token: string; code: number; tail: string }
  | { type: 'sessions'; sessions: SessionMeta[] }
  // The sessions that changed since the last list (a page asks for these with { type: 'patch' }).
  // order: all ids in order, only when it changed (a session came, went or moved).
  | { type: 'sessionsPatch'; changed: SessionMeta[]; removed: string[]; order?: string[] }
  | { type: 'event'; sessionId: string; event: Event }
  | { type: 'delta'; sessionId: string; text: string; reset?: boolean }
  // Events from seq on are gone (a rewind).
  | { type: 'truncate'; sessionId: string; seq: number }
  | { type: 'usage'; usage: Usage }
  | { type: 'settings'; settings: Settings }
  | { type: 'tasks'; tasks: Task[] }
  | { type: 'tasksPatch'; changed: Task[]; removed: string[]; order?: string[] }
  // Every artifact (server/artifacts.ts); port: where the server that runs them listens.
  | { type: 'artifacts'; artifacts: Artifact[]; port: number; prolifica: ProlificaState; dir?: string }
  | { type: 'artifactsPatch'; changed: Artifact[]; removed: string[]; order?: string[]; port: number; prolifica: ProlificaState; dir?: string }
  // An agent showed something in its session's preview pane (show_artifact).
  | { type: 'preview'; sessionId: string; target: PreviewTarget; at: number }
  // A session's board changed (server/board.ts).
  | { type: 'board'; sessionId: string; board: Board }

// A long-running command an agent started with start_task (server/tasks.ts).
// notify: how the agent hears that it ended: with its next message, in a turn of
// its own, or by stopping the turn it is in. told: it has heard.
export type TaskNotify = 'next' | 'turn' | 'interrupt'
export type Task = {
  id: string; sid: string; title: string; command: string; cwd: string; pid: number
  started: number; ended?: number; code?: number | null; stopped?: 'user' | 'agent'
  notify: TaskNotify; told?: boolean
  progress?: { pct: number; label?: string }   // read from a progress bar near the end of its log, while it runs
  action?: TaskAction   // an artifact page started it with prolifica.run (server/actions.ts)
  app?: string          // the id of the local app whose start command it runs: the user started it (server/apps.ts)
}
// The action of an artifact page that a task runs. changed and summary: from the last
// "[changed] <summary>" line in its log, set when it ends.
export type TaskAction = { artifact: string; name: string; args: string[]; changed?: boolean; summary?: string }

export type SlashCommand = { name: string; description: string; argumentHint: string }
export type HistoryItem = {
  id: string; cwd: string; title: string; firstPrompt: string; lastPrompt: string
  mtime: number; size: number; continuedIn: string | null; codingerId: string | null
  script?: boolean   // a program ran it (server/history.ts)
}
export type RecentDir = { path: string; ts: number; source: 'codinger' | 'claude' | 'both' }
// roots: the drives, on Windows.
export type DirListing = { path: string; parent: string | null; dirs: string[]; roots?: string[] }
