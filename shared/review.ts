// Your decision on the agent's changes (the For review section of the Files tab, web/src/review.ts):
// approve or reject each file of a group (the files the agent changed in one turn), and comments
// on lines, each with approve, reject or unsure. They go to the agent as one part of a message.

import { BOARD_PATH } from './board.ts'

export type Verdict = 'approve' | 'reject'
export type LineVerdict = Verdict | 'unsure'

// group: the seq of the message that started the turn; path: the file's absolute path; rel: the
// path the agent gets (relative to the session's folder when it is in it). A verdict with path '' is
// your decision on a whole review the agent asked for (go or no go): rel is its title, text your note;
// with no verdict, it is only your note.
export type FileVerdict = { group: string; path: string; rel: string; verdict?: Verdict; text?: string; createdAt?: number; editedAt?: number }
// line to end: lines of the file after the change; old: lines that the change removed (their
// numbers before it). code: the first of the lines, for context. quote: the passage you selected in
// a markdown file shown as a document (web/src/components/MdDoc.tsx); such a comment has no verdict.
// reaction: its text is an emoji alone, from the gutter beside a paragraph or a list item there.
// whole: a reaction to a whole passage (the Board's card or line), not to words in it: no highlight.
export type LineComment = { group?: string; path: string; rel: string; line: number; end: number; old?: boolean; code: string; quote?: string; reaction?: boolean; whole?: boolean; verdict: LineVerdict; text: string; createdAt?: number; editedAt?: number }

const WORD: Record<LineVerdict, string> = { approve: 'approve', reject: 'reject', unsure: 'unsure' }

// The text the agent receives.
export function formatReview(files: FileVerdict[], comments: LineComment[]): string {
  // Comments and reactions on the session's board go apart, by the item they are on.
  const board = comments.filter((c) => c.path === BOARD_PATH)
  comments = comments.filter((c) => c.path !== BOARD_PATH)
  const onBoard = board.length ? formatBoardNotes(board) : ''
  if (!files.length && !comments.length) return onBoard
  return [formatFiles(files, comments), onBoard].filter(Boolean).join('\n\n')
}

// The user's comments and reactions on passages of the board: the item, the passage, then the comment.
function formatBoardNotes(board: LineComment[]): string {
  const out = ['**Comments on your board:**']
  for (const c of board) {
    const q = (c.quote ?? '').replace(/\s+/g, ' ').trim()
    const on = `${c.code ? `item \`${c.code}\`, ` : ''}"${q.length > 200 ? `${q.slice(0, 200)}…` : q}"`
    out.push(c.reaction ? `- Reaction ${c.text.trim()} on ${on}` : `- On ${on}: ${c.text.trim().replace(/\n+/g, ' ')}`)
  }
  return out.join('\n')
}

function formatFiles(files: FileVerdict[], comments: LineComment[]): string {
  const quoted = comments.filter((c) => c.quote != null)
  comments = comments.filter((c) => c.quote == null)
  const out = [files.length || comments.length ? '**Review of your changes:**' : '**Comments on files:**']
  // A note with no verdict: the review stays open, and the user decides later.
  for (const d of files.filter((f) => !f.path)) out.push(`- ${d.verdict === 'approve' ? '**Go** for' : d.verdict === 'reject' ? '**No go** for' : 'A note, with no decision yet (the review stays open), on'} the review "${d.rel}"${d.text?.trim() ? `: ${d.text.trim().replace(/\n+/g, ' ')}` : ''}`)
  files = files.filter((f) => f.path)
  const list = (v: Verdict) => [...new Set(files.filter((f) => f.verdict === v).map((f) => `\`${f.rel}\``))].join(', ')
  if (files.some((f) => f.verdict === 'approve')) out.push(`- Approved: ${list('approve')}`)
  if (files.some((f) => f.verdict === 'reject')) out.push(`- Rejected: ${list('reject')}`)
  if (comments.length) {
    out.push('- Comments on lines:')
    for (const c of comments) {
      const at = `${c.rel}:${c.line}${c.end > c.line ? `-${c.end}` : ''}`
      const code = c.code.trim().slice(0, 120)
      // Comments from the cards beside the code (FileMargin.tsx) have no verdict: unsure is not said.
      const on = [c.verdict === 'unsure' ? '' : WORD[c.verdict], c.old ? (c.end > c.line ? 'removed lines' : 'removed line') : '', code ? `on \`${code.replace(/`/g, "'")}\`` : ''].filter(Boolean).join(', ')
      out.push(`  - \`${at}\` (${on}): ${c.text.trim().replace(/\n+/g, ' ')}`)
    }
  }
  // Comments on passages of a markdown file: the passage (its first 200 characters), then the comment.
  if (quoted.length) {
    const sub = out.length > 1 || files.length || comments.length
    if (sub) out.push('- Comments on passages of files:')
    for (const c of quoted) {
      const q = c.quote!.replace(/\s+/g, ' ').trim()
      out.push(`${sub ? '  ' : ''}- \`${c.rel}:${c.line}${c.end > c.line ? `-${c.end}` : ''}\` on "${q.length > 200 ? `${q.slice(0, 200)}…` : q}": ${c.text.trim().replace(/\n+/g, ' ')}`)
    }
  }
  return out.join('\n')
}
