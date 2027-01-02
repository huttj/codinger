// Long-running commands agents started with start_task (server/tasks.ts), of the workspace on view
// and the machines that the sidebar shows, or of one session (the filter at the top). Running
// ones first, then those that ended: each with its agent's critter and session,
// how long it ran, and its log, which follows the end while the task runs. Search
// shows the log's matching lines. Stop (two clicks) ends a running task. Ended
// ones go by themselves after a week (server/tasks.ts); the bin takes one now.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useEscape } from '../escape.ts'
import type { Task } from '../../../shared/types.ts'
import { api, labelOf, localId, machineOf, machineList, select, tasksShown, useStore } from '../store.ts'
import { ToSession } from './ToSession.tsx'
import { fatigue } from '../util.ts'
import { Mascot } from './Mascot.tsx'
import { FarMark } from './FarMark.tsx'
import { SessionFilter } from './SessionFilter.tsx'
import { BackIcon, CheckIcon, DashIcon, SearchIcon, TrashIcon, XIcon } from './Icons.tsx'
import { minutes, useNow } from '../cache.ts'
import { highlight } from '../highlight.ts'

const MAX = 1024 * 1024 // keep at most this much of a log on screen

// A line as a terminal shows it: a progress bar redraws its line with \r, so only the last draw stays.
export const lastDraw = (line: string) => line.split('\r').filter(Boolean).at(-1) ?? ''

export const stateOf = (t: Task) => !t.ended ? 'running' : t.stopped ? 'stopped' : t.code === 0 ? 'ok' : 'failed'
export const stateLabel = (t: Task) => !t.ended ? 'Running' : t.stopped ? `Stopped by ${t.stopped === 'user' ? 'you' : 'Claude'}` : t.code == null ? 'Ended' : `Exit code ${t.code}`

// Running: a pulsing dot. Ended: a check (exit 0), a cross (failed), or a dash (stopped).
export function StateMark({ t }: { t: Task }) {
  const st = stateOf(t)
  if (st === 'running') return <>
    <span className="task-dot running" title="Running" />
    {t.progress && <span className="task-pct" title={t.progress.label}>{t.progress.pct}%</span>}
  </>
  const Icon = st === 'ok' ? CheckIcon : st === 'failed' ? XIcon : DashIcon
  return <span className={`task-mark ${st}`} title={stateLabel(t)}><Icon size={12} /></span>
}

// How the agent asked to hear of the end (start_task's notify), and, once it ended, whether it has.
function notifyNote(t: Task) {
  const asked = t.notify === 'interrupt' ? 'The agent asked to be interrupted when this task ends.'
    : t.notify === 'turn' ? 'The agent asked for a message of its own when this task ends.'
    : 'The agent hears of the end with your next message; it did not ask for a message of its own.'
  return !t.ended ? asked : `${asked} ${t.told ? 'It has heard.' : 'It has not heard yet.'}`
}

export function TasksDialog({ onClose, first }: { onClose(): void; first?: string }) {
  useEscape(onClose)
  const st = useStore()
  useNow(1000)
  // The task it opened on is in the list too when it is of another workspace (a pick in the palette).
  const shown = tasksShown(), extra = first && !shown.some((x) => x.id === first) ? st.tasks.filter((x) => x.id === first) : []
  const all = [...shown, ...extra].sort((a, b) => Number(!!a.ended) - Number(!!b.ended) || (b.ended ?? b.started) - (a.ended ?? a.started))
  // The sessions that have tasks, in the order of the list. A session whose last task goes leaves the filter.
  const byId = new Map(st.sessions.map((s) => [s.id, s]))
  const sids = [...new Set(all.map((x) => x.sid))]
  const [only, setOnly] = useState('')
  const sid = sids.includes(only) ? only : ''
  const tasks = sid ? all.filter((x) => x.sid === sid) : all
  const running = tasks.filter((x) => !x.ended), ended = tasks.filter((x) => x.ended)
  const [pick, setPick] = useState(first ?? tasks[0]?.id ?? null)
  // On a phone the list and the task take turns: a tap shows the task, Back the list (styles.css).
  const [picked, setPicked] = useState(!!first)
  const t = tasks.find((x) => x.id === pick) ?? tasks[0]
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal tasks-modal${picked && t ? ' picked' : ''}`}>
        <div className="tasks-head">
          <button className="icon-btn tasks-back" aria-label="Back to the list" onClick={() => setPicked(false)}><BackIcon size={16} /></button>
          <h2><span className="tasks-h">Tasks</span><span className="tasks-h-one">{t?.title}</span></h2>
          {sids.length > 1 && <SessionFilter value={sid} onChange={setOnly}
            choices={sids.map((id) => ({ id, s: byId.get(id), title: byId.get(id)?.title ?? `Closed session ${localId(id)}`, n: all.filter((x) => x.sid === id).length }))} />}
          <span className="grow" /><button className="icon-btn" title="Close" onClick={onClose}><XIcon size={14} /></button></div>
        {!tasks.length ? <p className="muted">No tasks here yet. An agent starts one for a dev server, a watcher or a long build.</p> : (
          <div className="tasks-body">
            <div className="tasks-list">
              {/* Running is always there, so the list does not shift as tasks start and end. */}
              {([['Running', running], ['Ended', ended]] as const).map(([name, list]) => (list.length > 0 || name === 'Running') && (
                <div key={name} className="tasks-group">
                  <div className="tasks-group-head">{name}</div>
                  {!list.length && <div className="tasks-none">No running tasks</div>}
                  {list.map((x) => {
                    const s = byId.get(x.sid)
                    return (
                      <button key={x.id} className={`task-row${x.id === t?.id ? ' on' : ''}`} onClick={() => { setPick(x.id); setPicked(true) }}>
                        {s ? <Mascot status={s.status} look={s.look} fatigue={fatigue(s.context.used, s.context.window)} size={18} child={!!s.parentId} starred={s.starred} /> : <span className="task-nobody" />}
                        <span className="task-main">
                          <span className="task-name"><span className="task-title">{x.title}</span><FarMark id={x.id} /></span>
                          <span className="task-sub">{s?.title ?? 'Closed session'} · {minutes((x.ended ?? Date.now()) - x.started)}</span>
                        </span>
                        <StateMark t={x} />
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
            {t && <TaskView key={t.id} t={t} onClose={onClose} />}
          </div>
        )}
      </div>
    </div>
  )
}

function TaskView({ t, onClose }: { t: Task; onClose(): void }) {
  const st = useStore()
  const [log, setLog] = useState('')
  const size = useRef<number | null>(null) // the byte to read from next
  const pre = useRef<HTMLPreElement>(null)
  const stick = useRef(true) // follow the end until you scroll up
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<{ n: number; line: string }[] | null>(null)
  const [confirm, setConfirm] = useState(false)
  const s = st.sessions.find((m) => m.id === t.sid)
  const shown = useMemo(() => log.split('\n').map(lastDraw).join('\n'), [log])

  // The log's end at first, then what is added, every second while it runs (and once more after).
  useEffect(() => {
    let stop = false
    const pull = async () => {
      const r = await api<{ text: string; next: number }>(`/api/tasks/${t.id}/log${size.current == null ? '' : `?from=${size.current}`}`, 'GET')
      if (stop) return
      size.current = r.next
      if (r.text) setLog((l) => (l + r.text).slice(-MAX))
    }
    void pull()
    const timer = setInterval(() => { if (!t.ended || size.current == null) void pull() }, 1000)
    return () => { stop = true; clearInterval(timer) }
  }, [t.id, t.ended])
  useEffect(() => { const el = pre.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [log, hits])

  useEffect(() => {
    if (!q.trim()) { setHits(null); return }
    const timer = setTimeout(() => void api<{ n: number; line: string }[]>(`/api/tasks/${t.id}/search?q=${encodeURIComponent(q)}`, 'GET').then(setHits), 200)
    return () => clearTimeout(timer)
  }, [q, t.id, log])
  const mark = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (line: string) => {
      if (!needle) return line
      const out: React.ReactNode[] = []
      let i = 0, low = line.toLowerCase(), at: number
      while ((at = low.indexOf(needle, i)) >= 0) { out.push(line.slice(i, at), <mark key={at}>{line.slice(at, at + needle.length)}</mark>); i = at + needle.length }
      out.push(line.slice(i))
      return out
    }
  }, [q])

  return (
    <div className="task-view">
      <div className="task-info">
        <div className="task-top">
          <span className="task-meta muted">
            <StateMark t={t} /> {stateLabel(t)} · {s ? <ToSession className="link" id={s.id} go={() => { select(s.id); onClose() }}>{s.title}</ToSession> : 'closed session'} · <span title="Task id, in its log file name and in ps as codinger-task">task <span className="mono">{localId(t.id)}</span></span>
            {!t.ended && <> · pid {t.pid}</>}
            {/* With one machine there is nothing to tell apart. */}
            {machineList().length > 1 && <> · on {machineOf(t.id) ? labelOf(machineOf(t.id)) : 'this machine'}</>}
          </span>
          {!t.ended ? (
            <button className={confirm ? 'danger' : ''} onClick={() => { if (!confirm) { setConfirm(true); setTimeout(() => setConfirm(false), 4000); return } void api(`/api/tasks/${t.id}/stop`, 'POST') }}>
              {confirm ? 'Stop it?' : 'Stop'}
            </button>
          ) : (
            <button className={`icon-btn${confirm ? ' danger' : ''}`} title={confirm ? 'Click again to remove' : 'Remove task and its log (ended tasks go after 7 days)'}
              onClick={() => { if (!confirm) { setConfirm(true); setTimeout(() => setConfirm(false), 4000); return } void api(`/api/tasks/${t.id}`, 'DELETE') }}>
              <TrashIcon size={14} />
            </button>
          )}
        </div>
        <div className="task-notify muted">{notifyNote(t)}</div>
        <pre className="task-cmd hljs" title={`In ${t.cwd}`} dangerouslySetInnerHTML={{ __html: highlight(t.command, 'bash') }} />
      </div>
      <div className="task-tools">
        <div className="task-search"><SearchIcon size={13} /><input placeholder="Search the log" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {hits && <span className="muted">{hits.length >= 500 ? '500+' : hits.length} {hits.length === 1 ? 'line' : 'lines'}</span>}
      </div>
      <pre ref={pre} className="task-log" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8 }}>
        {hits
          ? hits.map((h) => <div key={h.n}><span className="task-ln">{h.n}</span>{mark(h.line)}</div>)
          : shown}
      </pre>
    </div>
  )
}
