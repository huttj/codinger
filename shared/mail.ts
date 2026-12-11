// Messages between sessions (server/mail.ts): the text Claude receives for one.

import type { MailFile, Part } from './types.ts'

type MailPart = Extract<Part, { kind: 'mail' }>

// Messages in a row from one sender, with no word from you in either session, before one waits for your OK.
export const MAX_RUN = 20

export function formatMail(p: MailPart): string {
  const who = `session \`${p.from}\` ("${p.title}"${p.relation ? `, your ${p.relation}` : ''})`
  if (p.idle) return `[Codinger] Your child ${who} ended its turn and is idle.${p.text ? ` ${p.text}` : ''}`
  if (p.decided || p.waits) return `[Codinger] ${p.text}`
  const head = p.replyTo
    ? `Reply \`${p.id}\` from ${who} to your message \`${p.replyTo.id}\` ("${p.replyTo.text}")`
    : `Message \`${p.id}\` from ${who}`
  // A child's last word before it ended its turn: one message, not a message and an idle note.
  // interrupt: its sender sent it into your turn, as the user's message during a turn goes in.
  return `[${head}${p.endTurn ? '. It then ended its turn and is idle' : ''}${p.interrupt ? '. It interrupts your turn: read it before you go on' : ''}]\n${p.text}${filesText(p.files)}`
}

// The files that came with a message: copies in the receiver's directory (server/mailfiles.ts).
const size = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${Math.round(n / 104857.6) / 10} MB`
const filesText = (files?: MailFile[]) => files?.length
  ? `\n\n[${files.length === 1 ? 'A file came' : `${files.length} files came`} with this message. Codinger put a copy in your directory, out of git:]\n${files.map((f) => `- \`${f.path}\` (${size(f.size)})`).join('\n')}`
  : ''

// The start of a message, to quote it in a reply.
export const excerpt = (text: string, n = 120) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
