// The user's own Chrome in a session that started without it. The agent asks with the tool use_chrome,
// you answer once on a block in the session, and Codinger adds an MCP server to the session.
//
// Claude Code: its own Chrome server, for the Claude extension. The running process gets it
// (Session.setMcp), so nothing restarts, and the prompt cache stays valid: the tools reach Claude at the
// end of the conversation, not in the system prompt. A session that starts with --chrome
// (shared/flags.ts) does not need this. `claude --help` does not list --claude-in-chrome-mcp. If an
// update of Claude Code removes it, the tools do not appear; --chrome is the way around that.
//
// The other agents: Google's Chrome DevTools MCP server, which connects to the Chrome that runs. You
// turn on remote debugging once in Chrome (CHROME_SETTING), and Chrome asks you to allow each connection.
// These CLIs take their MCP servers when they open the conversation, so the process ends between two
// turns and the next message resumes it.

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { hasChrome } from '../shared/flags.ts'
import { CHROME_SETTING, chromeName, providerOf } from '../shared/providers.ts'
import type { ChromeAsk, SessionMeta } from '../shared/types.ts'
import { CLAUDE } from './auth.ts'
import type { Tool } from './mcp.ts'

export type McpCommand = { type: 'stdio'; command: string; args: string[] }

type Ctx = {
  meta(id: string): SessionMeta | undefined
  apply(id: string): void   // give the session's process the servers it has on now
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  note(id: string, text: string): void
  say(id: string, text: string): void   // a line for you in the transcript
}
let ctx: Ctx
export const startChrome = (c: Ctx) => { ctx = c }

// npx of the Node that runs Codinger: an agent CLI can have another PATH.
function npx() {
  const own = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npx.cmd' : 'npx')
  return fs.existsSync(own) ? own : 'npx'
}

// The names of the tools are the same as with --chrome. The DevTools server sends no usage
// statistics, and does not send the addresses of pages to Google's CrUX service.
export function chromeServer(m: SessionMeta): Record<string, McpCommand> {
  if (!m.chrome || hasChrome(m.flags)) return {}
  return providerOf(m) === 'claude'
    ? { 'claude-in-chrome': { type: 'stdio', command: CLAUDE, args: ['--claude-in-chrome-mcp'] } }
    : { 'chrome-devtools': { type: 'stdio', command: npx(), args: ['-y', 'chrome-devtools-mcp@1', '--autoConnect', '--no-usage-statistics', '--no-performance-crux'] } }
}

const toolsOf = (m: SessionMeta) => providerOf(m) === 'claude'
  ? 'Its tools are mcp__claude-in-chrome__*. They may come as deferred tools: load them with ToolSearch.'
  : `Its tools come from the MCP server chrome-devtools (list_pages, new_page, navigate_page, take_snapshot and others). Work in a tab of your own: open it with new_page. If a tool cannot connect to Chrome, ask the user to turn on remote debugging at ${CHROME_SETTING} and to press Allow in Chrome, then try again.`

export const chromePrompt = (m: SessionMeta) => hasChrome(m.flags) ? '' : `

## ${chromeName(providerOf(m))}
This session started without ${chromeName(providerOf(m))}. When the task needs the user's own browser (a page behind their sign-in, a site that blocks scripts), ask for it with the use_chrome tool: the user answers once for this session. To look at a page you build, a headless browser is enough.
`

export const chromeTool = (id: string): Tool => ({
  name: 'use_chrome',
  description: 'Ask the user to turn on browser tools in this session, which work in the user\'s own Chrome, with the user\'s sign-ins. The user sees a block with your reason, and Allow and Do not allow. The answer holds for the whole session. Use it for work that needs a real browser: a page behind the user\'s sign-in, or a site that blocks scripts and fetches.',
  inputSchema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', description: 'What you will do in the browser, and why, in one or two short sentences to the user.' } } },
  run: ({ reason }) => {
    const m = ctx.meta(id)!
    if (m.chrome || hasChrome(m.flags)) return `${chromeName(providerOf(m))} is on in this session already. ${toolsOf(m)}`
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
  if (!m.archived) ctx.note(m.id, `The user ${yes ? `allowed ${chromeName(providerOf(m))} in this session. It is on now. ${toolsOf(m)}` : `did not allow ${chromeName(providerOf(m))} in this session. Do not ask again unless something changes.`}${words.trim() ? `\n\nThe user's note: ${words.trim()}` : ''}`)
}

// On or off from the session's menu. On also answers a request that is open.
export function setChrome(m: SessionMeta, on: boolean) {
  const open = on && m.chromeAsks?.find((x) => !x.answer)
  if (open) return answerChrome(m, open.id, true, '')
  m.chrome = on || undefined
  ctx.apply(m.id)
  if (on && providerOf(m) !== 'claude') ctx.say(m.id, `${chromeName(providerOf(m))} is on from your next message. Chrome must allow it too: turn on remote debugging once at ${CHROME_SETTING}, and press Allow when Chrome asks.`)
  ctx.changed()
}
