// Settings → Keyboard: the keys you can change. They are saved with the settings of this
// machine, so each browser that opens it has them.

import { useEffect, useState } from 'react'
import { KEY_ACTIONS, type KeyAction } from '../../../shared/keymap.ts'
import { keyOf, pressed, refused, showKey } from '../keymap.ts'
import { api, state, useStore } from '../store.ts'

const name = (a: KeyAction) => keyOf(a) ? showKey(keyOf(a)) : 'No key'

export function KeySettings() {
  const st = useStore()
  const [taking, setTaking] = useState<KeyAction | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  // An action that had the key loses it. The server leaves out the keys that are the default.
  const save = (a: KeyAction, key: string) => {
    const twin = KEY_ACTIONS.find((x) => x.id !== a && keyOf(x.id) === key)
    setNote(twin ? `${showKey(key)} was the key for "${twin.label}", which now has none.` : null)
    void api('/api/settings', 'PUT', { keys: { ...state.settings.keys, ...(twin && { [twin.id]: '' }), [a]: key } })
  }

  // While it waits for a key, no other part of the page gets one: ⌘K must not open the search.
  useEffect(() => {
    if (!taking) return
    const key = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') { setTaking(null); setErr(null); return }
      if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
      const k = pressed(e)
      const why = k ? refused(k) : `Use a letter, a digit or a sign together with ${showKey('mod+x').slice(0, -1).replace(/\+$/, '')}.`
      if (!k || why) { setErr(why); return }
      save(taking, k)
      setTaking(null); setErr(null)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [taking])

  return (
    <div className="settings-group">
      <h3 className="cost-h">Keyboard</h3>
      <p className="settings-help muted">Click a key, then press the new one. Esc keeps the old one.</p>
      {KEY_ACTIONS.map((a) => (
        <div className="key-row" key={a.id} data-pid={`key-${a.id}`}>
          <span className="key-label">{a.label}</span>
          {keyOf(a.id) !== a.key && taking !== a.id && <button type="button" className="link" onClick={() => { setErr(null); save(a.id, a.key) }}>Back to {showKey(a.key)}</button>}
          <button type="button" className={`key-btn${taking === a.id ? ' on' : ''}`} aria-label={`${a.label}: ${name(a.id)}. Change`}
            onBlur={() => { setTaking((t) => t === a.id ? null : t); setErr(null) }}
            onClick={() => { setErr(null); setNote(null); setTaking(a.id) }}>{taking === a.id ? 'Press a key…' : name(a.id)}</button>
        </div>
      ))}
      {note && <p className="settings-help muted" role="status">{note}</p>}
      {err && <p className="settings-help key-err" role="alert">{err}</p>}
    </div>
  )
}
