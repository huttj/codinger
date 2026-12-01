// The questions and items that Claude left open in a session, and which of them
// a message from the user answers.

import { itemsOf, type Item } from './blocks.ts'
import type { Event, Part } from './types.ts'

export type OpenItem = Item & { key: string }

// A message from the user (or, before December 2026, from the lead agent). Codinger's own notes (a task ended, the
// server stopped), autopilot's "go on" and messages from other sessions are
// not: the questions before them stay open, for the user to answer later.
export const fromUser = (e: Event): boolean => e.t === 'user' && e.from !== 'codinger' && e.from !== 'autopilot' && e.from !== 'mail'

// Questions and items in Claude's text since the user last spoke, keyed like
// the browser keys them ("<seq>.<block>:<id>").
export function openItemsOf(events: Event[]): OpenItem[] {
  const out: OpenItem[] = []
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (fromUser(e)) break
    if (e.t !== 'assistant' || e.synthetic) continue
    const here: OpenItem[] = []
    e.blocks.forEach((b, j) => { if (b.type === 'text') for (const it of itemsOf(b.text)) here.push({ ...it, key: `${e.seq}.${j}:${it.id}` }) })
    out.unshift(...here)
  }
  return out
}

// The open items marked critical that parts (a message the user sends) do not answer: an item
// needs a comment with text (not only a reaction) or Done, or an answer to a question inside it.
export function criticalUnanswered(events: Event[], parts: Part[]): OpenItem[] {
  const answered = new Set(parts.flatMap((p) =>
    p.kind === 'note' && p.itemKey && /[\p{L}\p{N}]/u.test(p.text) ? [p.itemKey]
    : p.kind === 'answer' && (p.choices?.length || p.text.trim() || p.images?.length) ? [p.askKey]
    : p.kind === 'done' ? p.items.map((i) => i.key) : []))
  const items = openItemsOf(events)
  // As in the browser (items.ts): a reply inside an item counts for the items around it, innermost first.
  for (const it of [...items].reverse()) {
    if (!it.parent || !answered.has(it.key)) continue
    const msg = it.key.slice(0, it.key.indexOf(':'))
    answered.add(`${msg}:${it.parent}`)
  }
  return items.filter((i) => i.kind === 'consider' && i.critical && !answered.has(i.key))
}
