// Claude in Chrome in a session that started without it. The agent asks with the tool use_chrome,
// you answer once on a block in the session, and Codinger adds Claude Code's own Chrome server to the
// running process (Session.setMcp). Nothing restarts, and the prompt cache stays valid: the
// tools reach Claude at the end of the conversation, not in the system prompt. A session that starts
// with --chrome (shared/flags.ts) does not need this.
//
// `claude --help` does not list --claude-in-chrome-mcp. If an update of Claude Code removes it, the
// tools do not appear; a session that starts with --chrome is the way around that.

import { randomUUID } from 'node:crypto'
import { hasChrome } from '../shared/flags.ts'
import { providerOf } from '../shared/providers.ts'
import type { ChromeAsk, SessionMeta } from '../shared/types.ts'
import { CLAUDE } from './auth.ts'
import type { Tool } from './mcp.ts'

type Ctx = {
  meta(id: string): SessionMeta | undefined
  apply(id: string): void   // hand the running process the servers it has on now
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  note(id: string, text: string): void
}
let ctx: Ctx
export const startChrome = (c: Ctx) => { ctx = c }

// The name Claude Code gives it with --chrome, so its tools have the same names.
export const chromeServer = (m: SessionMeta): Record<string, unknown> =>
  m.chrome && !hasChrome(m.flags) ? { 'claude-in-chrome': { type: 'stdio', command: CLAUDE, args: ['--claude-in-chrome-mcp'] } } : {}

const TOOLS = 'Its tools are mcp__claude-in-chrome__*. They may come as deferred tools: load them with ToolSearch.'

export const chromePrompt = (m: SessionMeta) => providerOf(m) !== 'claude' || hasChrome(m.flags) ? '' : `

## Claude in Chrome
This session started without Claude in Chrome. When the task needs the user's own browser (a page behind their sign-in, a site that blocks scripts), ask for it with the use_chrome tool: the user answers once for this session. To look at a page you build, a headless browser is enough.
`

export const chromeTool = (id: string): Tool => ({
  name: 'use_chrome',
  description: 'Ask the user to turn on Claude in Chrome in this session: the browser tools (mcp__claude-in-chrome__*), which work in the user\'s own Chrome, with the user\'s sign-ins. The user sees a block with your reason, and Allow and Do not allow. The answer holds for the whole session. Use it for work that needs a real browser: a page behind the user\'s sign-in, or a site that blocks scripts and fetches.',
  inputSchema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', description: 'What you will do in the browser, and why, in one or two short sentences to the user.' } } },
  run: ({ reason }) => {
    const m = ctx.meta(id)!
    if (m.chrome || hasChrome(m.flags)) return `Claude in Chrome is on in this session already. ${TOOLS}`
    const why = String(reason ?? '').trim()
    if (!why) throw new Error('Give a reason: the user reads it')
    const open = m.chromeAsks?.find((x) => !x.answer)
    if (open) return `You asked for this already (\`${open.id}\`): the user did not answer yet.`
    const x: ChromeAsk = { id: `c${randomUUID().slice(0, 7)}`, ts: Date.now(), reason: why.slice(0, 1000) }
    m.chromeAsks = [...m.chromeAsks ?? [], x].slice(-20)
    ctx.changed()
    void ctx.push({ title: m.title, body: 'Asks to use your Chrome', session: id })
    return `Held for the user's OK as \`${x.id}\`: the user sees a block in your session with your reason. You get a message with the answer. Go on with work that does not need the browser.`
  },
})

// Your answer on the block. The tools go to the process before the message that tells the agent.
export function answerChrome(m: SessionMeta, id: string, yes: boolean, words: string) {
  const x = m.chromeAsks?.find((a) => a.id === id)
  if (!x || x.answer) throw new Error('No such request, or you answered it already')
  x.answer = yes ? 'yes' : 'no'
  if (yes) { m.chrome = true; ctx.apply(m.id) }
  ctx.changed()
  if (!m.archived) ctx.note(m.id, `The user ${yes ? `allowed Claude in Chrome in this session. It is on now. ${TOOLS}` : 'did not allow Claude in Chrome in this session. Do not ask again unless something changes.'}${words.trim() ? `\n\nThe user's note: ${words.trim()}` : ''}`)
}

// On or off from the session's menu. On also answers a request that is open.
export function setChrome(m: SessionMeta, on: boolean) {
  const open = on && m.chromeAsks?.find((x) => !x.answer)
  if (open) return answerChrome(m, open.id, true, '')
  m.chrome = on || undefined
  ctx.apply(m.id)
  ctx.changed()
}
