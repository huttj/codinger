// Settings → Attention data (a pilot): a switch for each element of the attention data this machine
// keeps (server/attention.ts), and what each one cost on the days with data, to decide which to keep.

import { useEffect, useState } from 'react'
import { api, useStore } from '../store.ts'
import type { AttentionEl } from '../../../shared/types.ts'
import type { AttentionDay } from '../../../server/attention.ts'

const ELEMENTS: [AttentionEl, string, string][] = [
  ['parts', 'When each part was written', 'Times on each comment, answer, reaction, verdict and done item, and the first and last keystroke of the message. They go in the session’s events file.'],
  ['views', 'Which session is on view', 'Spans of time when a session is on view in a visible tab with focus, and the kind of device.'],
  ['input', 'Typing', 'Bursts of typing in the message box and the comment, answer and review boxes: counts and active seconds, never the text.'],
  ['reading', 'Reading', 'The time each message is on view and at the reading line, bursts of scroll and pointer activity, and <details> opened and closed.'],
]

const kb = (b: number) => b < 1024 ? `${Math.round(b)} B` : `${(b / 1024).toFixed(b < 10_240 ? 1 : 0)} KB`

export function AttentionData() {
  const st = useStore()
  const on = st.settings.attention ?? {}
  const [days, setDays] = useState<AttentionDay[] | null>(null)
  useEffect(() => { api<AttentionDay[]>('/api/attention/stats?days=7', 'GET').then(setDays, () => setDays([])) }, [])
  const n = days?.length || 1
  const sum = (f: (d: AttentionDay) => number) => (days ?? []).reduce((a, d) => a + f(d), 0)
  const min = sum((d) => d.min)
  return <>
    <div className="settings-group">
      <h3 className="cost-h">Attention data (pilot)</h3>
      <p className="muted small">Codinger keeps records of how you use each session in <code>~/.codinger/attention/</code>, one file for each day, to measure how much of your attention each session takes. Each element is off until you turn it on, on each machine.</p>
      {ELEMENTS.map(([k, label, tip]) => (
        <label key={k} className="settings-check" data-tip={tip}>
          <input type="checkbox" checked={on[k] === true} onChange={(e) => void api('/api/settings', 'PUT', { attention: { [k]: e.target.checked } })} />
          {label}
        </label>
      ))}
    </div>
    <div className="settings-group">
      <h3 className="cost-h">What each element costs</h3>
      {!days ? <p className="muted small">Loading…</p>
        : !days.length ? <p className="muted small">No data yet.</p>
        : <>
          <table className="mcp-table cost-table" data-pid="attention-cost">
            <thead><tr><th>Element</th><th>Size a day</th><th>Records a day</th><th>Handler time a day</th><th>Events a minute</th></tr></thead>
            <tbody>
              {ELEMENTS.map(([k, label]) => {
                const bytes = sum((d) => d.el[k].bytes), recs = sum((d) => d.el[k].recs), ms = sum((d) => d.el[k].ms), ev = sum((d) => d.el[k].ev)
                return <tr key={k}><td>{label}</td><td>{kb(bytes / n)}</td><td>{Math.round(recs / n)}</td><td>{(ms / n / 1000).toFixed(2)} s</td><td>{min ? (ev / min).toFixed(1) : '–'}</td></tr>
              })}
              <tr><td>Cost records</td><td>{kb(sum((d) => d.perfBytes) / n)}</td><td></td><td>{(sum((d) => d.srvMs) / n / 1000).toFixed(2)} s on the server</td><td></td></tr>
            </tbody>
          </table>
          <p className="muted small">Average of {n} {n === 1 ? 'day' : 'days'} with data. Handler time is the time the page spent in the element's code. Events a minute counts the events and samples it handled, for each minute the page had activity ({Math.round(min)} min). Sessions were on view for {Math.round(sum((d) => d.viewMin))} min.</p>
        </>}
    </div>
  </>
}
