// prolifica.run(action, args) and prolifica.runState(action) from an artifact page (shared/run.ts):
// this page sends the run to the server (server/actions.ts), asks the user to allow the action
// before its first run and after it changes, and follows the run until it ends, with a reply to
// the page at each change. Only from the artifact server's origin, so not from a page the frame
// went on to (a page on Prolifica).
// name: the artifact the frame shows as it is now; null for an old version, a URL, or nothing.
// sid: the session the page's chat goes to; the run reports to it (else the server picks the
// session that last changed the artifact).

import { useEffect, useRef } from 'react'
import { api, localId, machineOf } from '../store.ts'
import type { RunReply, RunRequest, RunState } from '../../../shared/run.ts'
import { confirmDialog } from './ConfirmDialog.tsx'

type Approval = { hash: string; artifact: string; action: string; title: string; command: string; cwd: string; args: string[]; again: boolean }

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms))

export function usePageRun(name: string | null, sid: string | null, frame: React.RefObject<HTMLIFrameElement | null>) {
  const sidRef = useRef(sid)
  sidRef.current = sid
  useEffect(() => {
    if (!name) return
    // A run goes on when the chat shows another session; it stops being followed only when the page goes.
    let gone = false
    const on = async (e: MessageEvent) => {
      const f = frame.current
      if (!f?.contentWindow || !f.src || e.source !== f.contentWindow || e.data?.codinger !== 'run') return
      const origin = new URL(f.src).origin
      if (e.origin !== origin) return
      const m = e.data as RunRequest
      const win = f.contentWindow
      const reply = (r: Omit<RunReply, 'codinger' | 'id'>) => win.postMessage({ codinger: 'run', id: m.id, ...r } satisfies RunReply, origin)
      // The receipt: the page knows that Codinger has it, and waits as long as it takes.
      reply({ ok: true, final: false })
      const s = sidRef.current
      // The run is on the artifact's machine, which knows only its own sessions.
      const own = s && machineOf(s) === machineOf(name) ? localId(s) : undefined
      const base = `/api/artifacts/${encodeURIComponent(name)}`
      const action = typeof m.action === 'string' ? m.action : ''
      try {
        if (m.op === 'state') return reply({ ok: true, final: true, run: await api<RunState | null>(`${base}/runs?action=${encodeURIComponent(action)}`, 'GET') })
        const body = { action, args: Array.isArray(m.args) ? m.args.map(String) : [], sid: own }
        let r = await api<{ run?: RunState; approve?: Approval }>(`${base}/run`, 'POST', body)
        if (r.approve) {
          const a = r.approve
          const yes = await confirmDialog({
            title: a.again ? `The action “${a.title}” changed. Let the page run it?` : `Let the page run “${a.title}”?`,
            body: `The page ${a.artifact} runs this command when you use it, with no agent. ${a.args.length ? 'It can add these arguments' : 'It adds no arguments'}. You allow it once, until artifact.json changes it.`,
            code: `${a.command}${a.args.length ? `\n\nArguments: ${a.args.join(' ')}` : ''}\n\nIn: ${a.cwd}`,
            action: 'Allow and run',
          })
          if (!yes) return reply({ ok: false, final: true, error: 'The user did not allow the action' })
          r = await api(`${base}/run`, 'POST', { ...body, approve: a.hash })
          if (r.approve) return reply({ ok: false, final: true, error: 'The action changed while the user looked at it: run it again' })
        }
        let run = r.run!
        reply({ ok: true, final: run.state !== 'running', run })
        let last = JSON.stringify(run), misses = 0
        while (!gone && run.state === 'running') {
          await sleep(1000)
          // A restart of Codinger or a short loss of the connection: try again for a minute.
          try { run = (await api<RunState | null>(`${base}/runs?task=${encodeURIComponent(run.task)}`, 'GET')) ?? { ...run, state: 'failed' }; misses = 0 }
          catch (err) { if (++misses > 60) throw err; continue }
          const now = JSON.stringify(run)
          if (now !== last || run.state !== 'running') reply({ ok: true, final: run.state !== 'running', run })
          last = now
        }
      } catch (err) { reply({ ok: false, final: true, error: (err as Error).message }) }
    }
    addEventListener('message', on)
    return () => { gone = true; removeEventListener('message', on) }
  }, [name])
}
