// End-to-end encryption, for the agents (docs/hub-encryption-design.md, section 5): the tool
// hub_encryption reads the state, and asks you to turn encryption on or to mark something "encrypted
// only". It changes nothing itself: you answer on a block in the session, and only a page that may
// see the encryption settings can say yes (server/index.ts, mayE2e).
//
// Encrypted only: a session or an artifact that goes only through encrypted connections. Others get its
// name, and nothing of it (server/sharing.ts). The mark stays, and holds, when the setting goes off.

import { randomUUID } from 'node:crypto'
import type { E2eLevel } from '../shared/e2e.ts'
import type { E2eAsk, SessionMeta } from '../shared/types.ts'
import type { Tool } from './mcp.ts'
import { e2eLevel, e2eState, setLevel } from './e2e.ts'

type Ctx = {
  meta(id: string): SessionMeta | undefined
  artifact(name: string): { encryptedOnly?: boolean } | undefined
  markArtifact(name: string, on: boolean): void
  changed(): void
  push(n: { title: string; body: string; session: string }): Promise<string | null>
  note(id: string, text: string): void
}
let ctx: Ctx
export const startE2eTool = (c: Ctx) => { ctx = c }

const SAYS: Record<E2eLevel, string> = {
  off: 'off. Whoever controls the hub can read what the user sees through it.',
  enabled: 'enabled. The hub cannot read what goes to and from paired browsers and machines. A browser that is not paired still works, and what it shows goes through the hub in readable form. A session or an artifact marked "encrypted only" shows its content only in paired ones.',
  required: 'required for everything. Only paired browsers and machines can connect to this machine through the hub, so the hub can read nothing of it.',
}
const NOT = 'Published transcripts are public in every case.'

// With the next message, when the agent has not heard of the level it is on now.
export function e2eNote(m: SessionMeta): string | null {
  const now = e2eLevel()
  if ((m.e2eTold ?? 'off') === now) return null
  m.e2eTold = now
  return `[Codinger] End-to-end encryption for remote access on this machine is now ${SAYS[now]}`
}

export const e2eTool = (id: string): Tool => ({
  name: 'hub_encryption',
  description: 'End-to-end encryption of the user\'s remote access: with it, the hub that connects the user\'s browsers and machines cannot read what passes through. With no arguments: the state now, and if this session is "encrypted only". Before you show sensitive data (customer data, secrets, health or money records) to a user who may read this session through the hub, check it. With ask: ask the user to turn encryption on (enable), or to mark this session (session) or an artifact (artifact) "encrypted only"; the user sees a block with your reason, and Yes and Not now. You cannot change it yourself: never change it in another way.',
  inputSchema: {
    type: 'object',
    properties: {
      ask: { type: 'string', enum: ['enable', 'session', 'artifact'], description: 'What to ask the user for. Omit it to read the state.' },
      artifact: { type: 'string', description: 'For ask: artifact: its name.' },
      reason: { type: 'string', description: 'For ask: why, in one or two short sentences to the user.' },
    },
  },
  run: ({ ask, artifact, reason }) => {
    const m = ctx.meta(id)!, level = e2eLevel()
    if (!ask) {
      const n = e2eState().devices, b = n.filter((d) => d.kind === 'web').length
      m.e2eTold = level
      return `End-to-end encryption on this machine is ${SAYS[level]}\nPaired: ${b} ${b === 1 ? 'browser' : 'browsers'}, ${n.length - b} ${n.length - b === 1 ? 'machine' : 'machines'}.\nThis session is ${m.encryptedOnly ? '' : 'not '}marked "encrypted only".\n${NOT}`
    }
    if (ask !== 'enable' && ask !== 'session' && ask !== 'artifact') throw new Error('ask is enable, session or artifact')
    const why = String(reason ?? '').trim()
    if (!why) throw new Error('Give a reason: the user reads it')
    const name = ask === 'artifact' ? String(artifact ?? '').trim() : undefined
    const a = name === undefined ? undefined : ctx.artifact(name)
    if (name !== undefined && !a) throw new Error(`There is no artifact "${name}"`)
    if (ask === 'enable' ? level !== 'off' : ask === 'session' ? m.encryptedOnly && level !== 'off' : a!.encryptedOnly && level !== 'off') return 'It is so already. Nothing to ask.'
    const open = m.e2eAsks?.find((x) => !x.answer && x.what === ask && x.artifact === name)
    if (open) return `You asked for this already (\`${open.id}\`): the user did not answer yet.`
    const x: E2eAsk = { id: `e${randomUUID().slice(0, 7)}`, ts: Date.now(), what: ask, reason: why.slice(0, 1000), ...(name ? { artifact: name } : {}) }
    m.e2eAsks = [...m.e2eAsks ?? [], x].slice(-20)
    ctx.changed()
    void ctx.push({ title: m.title, body: ask === 'enable' ? 'Asks you to turn on end-to-end encryption' : `Asks you to mark ${ask === 'session' ? 'this session' : 'an artifact'} "encrypted only"`, session: id })
    return `Held for the user's OK as \`${x.id}\`: the user sees a block in your session with your reason. You get a message with the answer. Until then, do not show the sensitive data. Go on with work that does not need it.`
  },
})

// Your answer on the block.
export function answerE2e(m: SessionMeta, id: string, yes: boolean, words: string) {
  const x = m.e2eAsks?.find((a) => a.id === id)
  if (!x || x.answer) throw new Error('No such request, or you answered it already')
  if (yes) {
    if (e2eLevel() === 'off') setLevel('enabled')
    if (x.what === 'session') m.encryptedOnly = true
    if (x.what === 'artifact') ctx.markArtifact(x.artifact!, true)
  }
  x.answer = yes ? 'yes' : 'no'
  m.e2eTold = e2eLevel()
  ctx.changed()
  const what = x.what === 'enable' ? 'turn on end-to-end encryption' : `mark ${x.what === 'session' ? 'this session' : `the artifact "${x.artifact}"`} "encrypted only"`
  if (!m.archived) ctx.note(m.id, `The user said ${yes ? 'yes' : 'not now'} to your request to ${what}${yes ? `. End-to-end encryption is ${SAYS[e2eLevel()]}` : '. Do not ask again unless something changes.'}${words.trim() ? `\n\nThe user's note: ${words.trim()}` : ''}`)
}
