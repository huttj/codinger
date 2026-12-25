// Actions: commands that an artifact page runs itself, with prolifica.run (shared/run.ts), as
// Codinger tasks, with no agent turn. artifact.json declares them:
//
//   "actions": { "refresh": { "title": "Refresh the data", "command": "tools/refresh.sh",
//                             "cwd": "~/Projects/x", "args": ["all", "ado", "prs"] } }
//
// The page gives only the name of an action and arguments from its "args" list: never a command.
// The command runs in a shell, with the arguments after it, each in single quotes. cwd: "~" is the
// home folder; with no cwd, the artifact's folder.
//
// The user allows each action in Codinger's page before its first run, and again when its command,
// cwd or args change: the approvals are in ~/.codinger/artifact-actions.json (a hash of each),
// apart from artifact.json, which agents write. Only a request from the browser can allow one.
//
// When the run ends, the agent session hears of it (index.ts taskEnded):
// - the log has a line "[changed] <summary>": a turn of its own, with the summary and the end of the log;
// - no such line, and the command failed: with the session's next message;
// - no such line, and the command ended well: never. No agent turn, so no cost.
// The session: the one that the page's chat goes to, else the one that last changed the artifact.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Task } from '../shared/types.ts'
import type { RunState } from '../shared/run.ts'
import { ARTIFACTS, lastSessionOf } from './artifacts.ts'
import { allTasks, readLog, startTask } from './tasks.ts'
import { DATA, expandHome } from './store.ts'
import { readSafe, writeSafeQuiet } from './safefile.ts'

const APPROVALS = path.join(DATA, 'artifact-actions.json')
let approvals: Record<string, Record<string, string>> = readSafe(APPROVALS) ?? {}

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i
const MAX_ARGS = 20

export type ActionDef = { title?: string; command: string; cwd?: string; args?: string[] }
// What the user allows: what runs, and where. A change to any of it asks again.
export type Approval = { hash: string; artifact: string; action: string; title: string; command: string; cwd: string; args: string[]; again: boolean }

export class ActionError extends Error { status = 400 }

function actionOf(artifact: string, action: string): { def: ActionDef; cwd: string; title: string; pageTitle: string } {
  if (!NAME_RE.test(artifact)) throw new ActionError(`No artifact ${artifact}`)
  let m: { title?: string; actions?: Record<string, ActionDef> }
  try { m = JSON.parse(fs.readFileSync(path.join(ARTIFACTS, artifact, 'artifact.json'), 'utf8')) }
  catch { throw new ActionError(`The artifact ${artifact} has no artifact.json that Codinger can read`) }
  const def = Object.hasOwn(m.actions ?? {}, action) ? m.actions![action] : undefined
  if (!def) throw new ActionError(`artifact.json of ${artifact} has no action "${action}"`)
  if (typeof def.command !== 'string' || !def.command.trim()) throw new ActionError(`The action "${action}" has no command`)
  if (def.args != null && (!Array.isArray(def.args) || def.args.some((a) => typeof a !== 'string'))) throw new ActionError(`The args of the action "${action}" must be a list of strings`)
  const cwd = def.cwd ? path.resolve(expandHome(def.cwd)) : path.join(ARTIFACTS, artifact)
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new ActionError(`The cwd of the action "${action}" is not a folder: ${cwd}`)
  return { def, cwd, title: String(def.title ?? action), pageTitle: String(m.title ?? artifact) }
}

const hashOf = (def: ActionDef, cwd: string) => createHash('sha256').update(JSON.stringify({ command: def.command, cwd, args: def.args ?? [] })).digest('hex').slice(0, 32)

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

// The run of that action that runs now, else its last run.
const runsOf = (artifact: string, action: string) => allTasks().filter((t) => t.action?.artifact === artifact && t.action.name === action)

export function runOf(t: Task, session?: string): RunState {
  const a = t.action!
  return {
    task: t.id, action: a.name, args: a.args, title: t.title,
    state: !t.ended ? 'running' : t.stopped ? 'stopped' : t.code === 0 ? 'done' : 'failed',
    started: t.started, ended: t.ended, code: t.code, progress: t.progress,
    changed: a.changed, summary: a.summary, session,
  }
}

export function lastRun(artifact: string, action: string): Task | undefined {
  return runsOf(artifact, action).sort((x, y) => y.started - x.started)[0]
}

// Start the action, or follow its run that runs now. sid: the session the page's chat goes to.
// approve: the hash of the approval the user gave in the page just now (fromUser: from the browser).
// Without a valid approval it returns what to ask the user, and runs nothing.
export function runAction(o: { artifact: string; action: string; args: unknown; sid?: string; approve?: unknown; fromUser: boolean; known(sid: string): boolean }):
  { task: Task; joined: boolean } | { approve: Approval } {
  const { def, cwd, title, pageTitle } = actionOf(o.artifact, o.action)
  const now = runsOf(o.artifact, o.action).find((t) => !t.ended)
  if (now) return { task: now, joined: true }
  if (o.args != null && !Array.isArray(o.args)) throw new ActionError('args must be a list of strings')
  const args = ((o.args ?? []) as unknown[]).map(String)
  if (args.length > MAX_ARGS) throw new ActionError(`At most ${MAX_ARGS} arguments`)
  const bad = args.filter((a) => !(def.args ?? []).includes(a))
  if (bad.length) throw new ActionError(`The action "${o.action}" does not take ${bad.map((a) => JSON.stringify(a)).join(', ')}. It takes: ${(def.args ?? []).join(', ') || 'no arguments'}`)
  const hash = hashOf(def, cwd)
  const given = approvals[o.artifact]?.[o.action]
  if (given !== hash) {
    if (o.approve !== hash || !o.fromUser) return { approve: { hash, artifact: o.artifact, action: o.action, title, command: def.command, cwd, args: def.args ?? [], again: !!given } }
    ;(approvals[o.artifact] ??= {})[o.action] = hash
    writeSafeQuiet(APPROVALS, JSON.stringify(approvals, null, 1), { keep: true })
  }
  const sid = o.sid && o.known(o.sid) ? o.sid : lastSessionOf(o.artifact)
  if (!sid || !o.known(sid)) throw new ActionError(`No session to report to: open the chat of ${o.artifact}, or let a session change it first`)
  const command = [def.command.trim(), ...args.map(q)].join(' ')
  const task = startTask(sid, { title: `${title} · ${pageTitle}`, command, cwd, notify: 'next', action: { artifact: o.artifact, name: o.action, args } })
  return { task, joined: false }
}

// The run ended: read its "[changed] <summary>" line, and say when the session hears of it.
// quiet: never (nothing changed); next: with its next message (it failed); turn: now.
export function actionEnded(t: Task): 'quiet' | 'next' | 'turn' {
  const a = t.action!
  const line = readLog(t.id, undefined, 64 * 1024).text.split('\n').map((l) => l.split('\r').at(-1)!.trim()).filter((l) => /^\[changed\]/i.test(l)).at(-1)
  a.changed = line != null
  if (line != null) a.summary = line.replace(/^\[changed\]\s*/i, '').slice(0, 500) || undefined
  if (t.stopped) return 'next'
  return a.changed ? 'turn' : t.code === 0 ? 'quiet' : 'next'
}
