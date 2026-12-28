// read_session waits for the user's OK before an agent reads a session in another workspace. This
// guard holds the same line on disk: a PreToolUse hook of Claude Code asks here before a tool that can
// read files (server/index.ts, launch), and gets "deny" when the call names the transcript of such a
// session, or all transcripts at once.
//
// It sees the text of the call only: a script that opens the files by itself is not seen. And it is
// there for Claude Code only; other agent CLIs have the rule in their prompt.

import os from 'node:os'
import path from 'node:path'

// id: the session's id here; csids: its ids in Claude Code (one for each conversation it had), the names of its transcript files.
export type Closed = { id: string; csids: string[]; title: string }

export const GUARDED_TOOLS = 'Bash|Read|Grep|Glob|Monitor'

// The hook's command. Most calls name no transcript and end in the shell, with no request. With no
// answer from Codinger, a call that does is refused.
export const guardCommand = (url: string) =>
  `i=$(cat); case "$i" in *events*|*sessions.db*|*.jsonl*|*.claude/projects*) printf %s "$i" | curl -sf -m 5 -X POST -H 'content-type: application/json' --data-binary @- '${url}' || printf %s '${JSON.stringify(deny('Codinger did not answer, so this read of session files is refused. Try again.'))}';; esac; exit 0`

export function deny(why: string) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } }
}

const strings = (x: unknown): string[] => typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(strings) : []
const norm = (s: string) => s.replaceAll('\\', '/')

// Why the call may not go, or null. closed: the sessions that this one may not read without an OK.
export function readRefusal(call: { tool_name?: string; tool_input?: unknown; cwd?: string }, closed: Closed[], data: string): string | null {
  if (!closed.length) return null
  const input = norm(strings(call.tool_input).join('\n')), cwd = norm(call.cwd ?? ''), home = norm(os.homedir())
  const text = input.replaceAll('$HOME', home).replaceAll('${HOME}', home).replace(/(^|[\s"'=(:])~(?=\/)/gm, `$1${home}`)
  const events = norm(path.join(data, 'events')), projects = `${home}/.claude/projects`
  const inEvents = text.includes(events) || cwd.startsWith(events), inProjects = text.includes(projects) || cwd.startsWith(projects)
  // One transcript by its name.
  const one = closed.find((s) => text.includes(`${s.id}.jsonl`) || (inEvents && text.includes(s.id)) || s.csids.some((c) => text.includes(c)))
  if (one) return `The session "${one.title}" is in another workspace, so a read of it needs the user's OK. Its files on disk are no way around that: use read_session with the id ${one.id}, and wait for the answer.`
  // The database has the last words of every session.
  if (text.includes(norm(path.join(data, 'sessions.db')))  || (/(^|[\s"'/])sessions\.db\b/.test(text) && cwd.startsWith(norm(data)))) return 'The database of the sessions has text of sessions that need the user\'s OK. Use list_sessions to find sessions, and read_session to read one.'
  // All of them: a folder, or a pattern, and no file of a session by name.
  const named = /\b[0-9a-f]{8}(-[0-9a-f-]{27})?(\.jsonl|\/)/.test(text)
  const reads = call.tool_name !== 'Bash' || /\b(cat|head|tail|less|grep|rg|ag|awk|sed|jq|python3?|node|perl|ruby|cp|tar|zip|strings|sqlite3|xargs|while|for)\b/.test(text)
  const rest = text.replaceAll(new RegExp(`${projects.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^\\s/"']+/memory\\b`, 'g'), '')
  if (!named && reads && call.tool_name !== 'Glob' && (inEvents || rest.includes(projects) || (inProjects && cwd.startsWith(projects) && !cwd.includes('/memory')))) return 'This reads the transcripts of all sessions, and some of them need the user\'s OK. Name the file of one session, or use read_session.'
  return null
}
