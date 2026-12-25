// prolifica.run(action, args): an artifact page runs one of the commands that its artifact.json
// declares under "actions", as a Codinger task, with no agent turn (server/actions.ts). The
// agent session hears of the run only when the command says that the data changed.
//
//   if (prolifica.canRun) {
//     const run = await prolifica.run('refresh', ['ado'], { onUpdate: (r) => showProgress(r) })
//     // run: { state: 'done' | 'failed' | 'stopped', changed, summary, code, ... } (RunState)
//   }
//   const last = await prolifica.runState('refresh')   // the run now, or the last one; null if none
//
// The promise of run ends when the command ends. If the action runs already (the page loaded
// again during a run), run follows that run (joined: true) and does not start a second one.
// It fails when the user does not allow the command, when the action or an argument is not in
// artifact.json, or when no Codinger page is around this page.
//
// The artifact server adds runBridge to the page as it is now, in a Codinger frame, after
// Prolifica's bridge, by its source (server/artifacts.ts): so it uses nothing from outside itself.
// A page on Prolifica, or a page in a tab of its own, has no prolifica.run. The page sends
// {codinger: 'run'} to Codinger's page only (app: its origin), and takes replies only from it;
// web/src/components/PageRun.ts sends the run to the server and follows it.

export type RunState = {
  task: string            // the id of the Codinger task that runs it
  action: string; args: string[]; title: string
  state: 'running' | 'done' | 'failed' | 'stopped'
  started: number; ended?: number; code?: number | null
  progress?: { pct: number; label?: string }
  changed?: boolean       // after the end: the log has a "[changed] <summary>" line
  summary?: string
  session?: string        // the title of the agent session that hears of a change
  joined?: boolean        // run found this run already running, and followed it
}

export type RunRequest = { codinger: 'run'; id: number; op: 'start' | 'state'; action: string; args?: string[] }
// final: false for the receipt and for each change of the run; true with the result.
export type RunReply = { codinger: 'run'; id: number; ok: boolean; final: boolean; error?: string; run?: RunState | null }

export function runBridge(app: string): void {
  const P = (window as unknown as { prolifica?: Record<string, unknown> }).prolifica
  if (!P || parent === window || !app) return
  let n = 0
  type Wait = { ok(v: unknown): void; fail(e: Error): void; timer: number; onUpdate?: (r: unknown) => void }
  const wait = new Map<number, Wait>()
  addEventListener('message', (e) => {
    const d = e.data
    if (e.source !== parent || e.origin !== app || !d || d.codinger !== 'run') return
    const w = wait.get(d.id)
    if (!w) return
    clearTimeout(w.timer)
    if (!d.ok) { wait.delete(d.id); w.fail(new Error(d.error || 'Codinger did not run the action')); return }
    if (!d.final) { if (d.run && w.onUpdate) try { w.onUpdate(d.run) } catch (err) { console.error(err) } return }
    wait.delete(d.id)
    w.ok(d.run ?? null)
  })
  const ask = (m: { op: 'start' | 'state'; action: string; args?: string[] }, onUpdate?: (r: unknown) => void) => new Promise((ok, fail) => {
    const id = ++n
    // No receipt: no Codinger page is around this page (or it has no listener for it).
    const timer = window.setTimeout(() => { wait.delete(id); fail(new Error('No Codinger page is around this page')) }, 3000)
    wait.set(id, { ok, fail, timer, onUpdate })
    parent.postMessage({ codinger: 'run', id, ...m }, app)
  })
  P.canRun = true
  P.run = (action: unknown, args?: unknown, opts?: { onUpdate?: unknown }) => {
    const a = String(action ?? '').trim()
    if (!a) return Promise.reject(new Error('prolifica.run: give the name of an action in artifact.json'))
    if (args != null && !Array.isArray(args)) return Promise.reject(new Error('prolifica.run: args must be an array of strings'))
    const on = typeof opts?.onUpdate === 'function' ? opts.onUpdate as (r: unknown) => void : undefined
    return ask({ op: 'start', action: a, args: ((args ?? []) as unknown[]).map(String) }, on)
  }
  P.runState = (action: unknown) => ask({ op: 'state', action: String(action ?? '').trim() })
}
