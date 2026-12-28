// Start fresh from notes: the session's agent starts a new, empty conversation in the same session.
// First a one-off call brings the notes up to date (server/notes.ts), with a "Right now" section.
// Then the session gets a new conversation id (Session.startFresh). The id, name, board, child
// sessions and tasks belong to the session, so they stay, and so do its transcript and its spend.
// The first message after it takes the notes and your last messages along (seedOf). No message goes
// by itself, so a fresh start costs only the notes call until you write.

import type { Event, SessionMeta } from '../shared/types.ts'
import { withoutImages } from '../shared/images.ts'
import { fromUser } from '../shared/inbox.ts'
import { notesFile } from '../shared/notes.ts'
import { freshNotes, readNotes } from './notes.ts'
import { eventsFile } from './store.ts'
import { partText, slashCommand, type Session } from './session.ts'

const LAST = 3              // your last messages that go along, each with the agent's answer
const MAX_YOURS = 4000      // characters of each message
const MAX_ANSWER = 6000

type Run = { done: Promise<void>; end(): void }
const running = new Map<string, Run>()

// Waits until a fresh start of this session ended, so that a message goes into the new conversation.
export const freshDone = (id: string): Promise<void> | undefined => running.get(id)?.done

// Your Stop during the notes call: the conversation stays. The notes call itself still ends.
export function cancelFresh(s: Session, say = true): boolean {
  const run = running.get(s.meta.id)
  if (!run) return false
  running.delete(s.meta.id)
  s.setFresh(false)
  if (say) s.notice('You stopped the fresh start. The conversation is as it was.')
  run.end()
  return true
}

// update: bring the notes up to date first; without it, the notes as they are. after: the session is
// free again. Returns why it cannot start, or null.
export function startFresh(s: Session, update: boolean, after: () => void): string | null {
  const m = s.meta
  if (!m.started) return 'This session has no conversation yet'
  if (running.has(m.id)) return 'This session is starting fresh already'
  if (s.inTurn) return 'Wait for the turn to end'
  if (m.notes?.running) return 'Codinger makes a call on this session now. Try again in a minute'
  if (!update && !readNotes(m)) return 'This session has no notes yet'
  let end = () => {}
  const run: Run = { done: new Promise<void>((r) => { end = r }), end: () => end() }
  running.set(m.id, run)
  s.setFresh(true)
  void (async () => {
    let why: string | null = null
    try { if (update) why = await freshNotes(s) } catch (e) { why = e instanceof Error ? e.message : String(e) }
    if (running.get(m.id) !== run) return   // stopped
    running.delete(m.id)
    s.setFresh(false)
    if (!why && s.inTurn) why = 'background work started a turn meanwhile'
    if (why) s.notice(`The session did not start fresh, and the conversation is as it was: ${why}`, 'warn')
    else s.startFresh()
    run.end()
    after()
  })().catch((e) => { console.error(`[fresh ${m.id}]`, e); run.end() })
  return null
}

const cut = (t: string, max: number) => t.length > max ? `${t.slice(0, max)}\n… (cut)` : t

// Your last messages, each with the last text of the agent's answer.
function lastMessages(events: Event[]): string {
  const at = events.flatMap((e, i) => fromUser(e) && e.t === 'user' && !slashCommand(e.parts) ? [i] : []).slice(-LAST)
  return at.map((i, n) => {
    const e = events[i], answers = events.slice(i + 1, at[n + 1])
    const yours = e.t === 'user' ? withoutImages(e.parts.map(partText).join('\n\n')).trim() : ''
    const answer = answers.flatMap((x) => x.t === 'assistant' && !x.synthetic ? x.blocks.flatMap((b) => b.type === 'text' && b.text.trim() ? [b.text] : []) : []).at(-1)
    return `<user-message at="${new Date(e.ts).toISOString()}">\n${cut(yours, MAX_YOURS)}\n</user-message>`
      + (answer ? `\n<your-answer>\n${cut(withoutImages(answer).trim(), MAX_ANSWER)}\n</your-answer>` : '')
  }).join('\n')
}

// What the first message of the new conversation takes along, before the message itself.
// events: the transcript up to the fresh start.
export function seedOf(m: SessionMeta, events: Event[]): string {
  const notes = readNotes(m)
  return `[Codinger] The user started this session fresh from its notes. This is a new conversation in the same session: its id (${m.id}), name, board, child sessions and tasks are as before. You do not remember the earlier conversation. Below are your notes on it, and the user's last messages with your answers. They are the past: the new message comes after them.

- Treat this as a compaction: read again the guides and files that you need after one.
- The "Right now" section of the notes says where the work stands. When it is no longer true, change it or remove it.
- When the notes miss a detail, search the earlier conversation in \`${eventsFile(m.id)}\` (one JSON event on each line; lines can be very long, so print only the text around a match, for example with \`grep -o '.\\{0,200\\}word.\\{0,300\\}'\`). Do not read the whole file.

<notes file="${notesFile(m.id)}">
${notes ?? '(none)'}
</notes>

<last-messages>
${lastMessages(events)}
</last-messages>`
}
