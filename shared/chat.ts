// prolifica.chat(text): an artifact page puts a message in the composer of the session beside it,
// for the user to read and send. This script replaces the prolifica.chat of Prolifica's bridge,
// which makes a comment on the isle there ({ via: 'comment' }) for agents to read later.
//
//   if (prolifica.canChat) await prolifica.chat('Move ADO 716245 to Ready for QA')
//     -> { via: 'chat', session: '<title of the session>', duplicate: false }
//
// The chat opens if it does not show. The promise fails when no session takes the message: the page
// is not in Codinger's preview pane, on the Artifacts page or in a tab of its own. duplicate: the composer had
// that text already, so it did not go in again.
//
//   const r = await prolifica.chat('Dismiss: a, b', { replace: 'Dismiss: a' })
//     -> { via: 'chat', session, duplicate: false, replaced: true }
//
// replace: a text the page put in the composer before. While the composer still has it, the new
// text goes in its place (replaced: true), and an empty text takes it out. Else (the user sent it
// or deleted it) the text goes at the end, as without replace (replaced: false).
//
//   await prolifica.chatQueued('Dismiss: a, b')  -> true while the composer has that text
//
// So a page can join its requests in one message until the user sends it, and show what is not sent.
//
// The artifact server adds chatBridge to each page that Codinger frames, after Prolifica's
// bridge, by its source (server/artifacts.ts): so it uses nothing from outside itself. The page
// sends {codinger: 'chat'} to Codinger's page only (app: its origin), and takes replies only from
// it; web/src/components/ArtifactNotes.tsx puts the text in the composer.

export type ChatRequest = { codinger: 'chat'; id: number; text: string; replace?: string; has?: boolean }
export type ChatReply = { codinger: 'chat'; id: number; ok: boolean; error?: string; session?: string; duplicate?: boolean; replaced?: boolean; queued?: boolean }

export const CHAT_MAX = 4000

export function chatBridge(app: string): void {
  const P = (window as unknown as { prolifica?: Record<string, unknown> }).prolifica
  if (!P || parent === window || !app) return
  let n = 0
  const wait = new Map<number, { ok(v: unknown): void; fail(e: Error): void; timer: number }>()
  addEventListener('message', (e) => {
    const d = e.data
    if (e.source !== parent || e.origin !== app || !d || d.codinger !== 'chat') return
    const w = wait.get(d.id)
    if (!w) return
    wait.delete(d.id)
    clearTimeout(w.timer)
    if (!d.ok) w.fail(new Error(d.error || 'Codinger did not take the message'))
    else if (d.queued !== undefined) w.ok(!!d.queued)
    else w.ok({ via: 'chat', session: d.session, duplicate: !!d.duplicate, replaced: !!d.replaced })
  })
  P.canChat = true
  const ask = (m: { text: string; replace?: string; has?: boolean }) => new Promise((ok, fail) => {
    const id = ++n
    // No answer: no session is beside the page (Codinger's page has no listener for it).
    const timer = window.setTimeout(() => { wait.delete(id); fail(new Error('No Codinger session is open beside this page')) }, 3000)
    wait.set(id, { ok, fail, timer })
    parent.postMessage({ codinger: 'chat', id, ...m }, app)
  })
  P.chat = (text: unknown, opts?: { replace?: unknown }) => {
    const t = String(text ?? '').trim()
    const replace = opts?.replace == null ? undefined : String(opts.replace).trim() || undefined
    if (!t && !replace) return Promise.reject(new Error('prolifica.chat: the text is empty'))
    if (t.length > 4000) return Promise.reject(new Error('prolifica.chat: the text is longer than 4000 characters'))
    return ask({ text: t, replace })
  }
  P.chatQueued = (text: unknown) => ask({ text: String(text ?? '').trim(), has: true })
}
