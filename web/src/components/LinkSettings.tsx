// Settings → Link previews: what the cards of links show, the hosts for each list, and the
// handlers that make the cards: the built-in one for web pages, and the extras (server/extras.ts),
// each with its switch. An extra is off until the user turns it on.

import { useEffect, useState } from 'react'
import { api, currentMachine, urlOf, useStore } from '../store.ts'
import { Select } from './Select.tsx'
import { shortPath } from './DirPicker.tsx'
import { forgetExtraHosts } from '../linkpreview.ts'
import { PREFETCH_HOSTS, PREVIEW_MODES, type ExtraInfo } from '../../../shared/linkpreview.ts'
import { mfetch } from '../e2e.ts'

// A list of hosts for the link cards: the hosts whose cards the page gets in advance, or whose
// cards show no image or no text. Saved when the field loses focus or on Enter.
function HostList({ hosts, setting, label, tip }: { hosts: string[]; setting: 'linkPrefetch' | 'linkNoImages' | 'linkNoText'; label: string; tip: string }) {
  const [text, setText] = useState(hosts.join(', '))
  useEffect(() => setText(hosts.join(', ')), [hosts.join()])
  const save = () => {
    const list = text.split(/[\s,]+/).filter(Boolean)
    if (list.join() !== hosts.join()) void api('/api/settings', 'PUT', { [setting]: list })
  }
  return (
    <label className="settings-check prefetch-hosts" data-tip={tip}>
      {label}
      <input value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} placeholder="no hosts" spellCheck={false} />
    </label>
  )
}

export function LinkSettings() {
  const st = useStore()
  const [extras, setExtras] = useState<ExtraInfo[] | null>(null)
  const machine = currentMachine()
  const load = () => mfetch(urlOf('/api/extras', machine)).then((r) => r.ok ? r.json() : null).then((j) => setExtras(j?.extras ?? [])).catch(() => setExtras([]))
  useEffect(() => { void load() }, [machine])
  const flip = async (x: ExtraInfo) => {
    setExtras((l) => l && l.map((e) => e.id === x.id ? { ...e, on: !x.on } : e))
    await api('/api/settings', 'PUT', { extra: { id: x.id, on: !x.on } })
    forgetExtraHosts()
    await load()
  }
  return <>
    <div className="settings-group">
      <h3 className="cost-h">Cards</h3>
      <label className="settings-check">
        Cards for links in messages:
        <Select value={st.settings.linkPreviews ?? 'both'} onChange={(v) => void api('/api/settings', 'PUT', { linkPreviews: v })}
          options={PREVIEW_MODES.map(([m, label]) => ({ value: m, label }))} />
      </label>
      <HostList hosts={st.settings.linkPrefetch ?? PREFETCH_HOSTS} setting="linkPrefetch" label="Get the cards in advance for"
        tip="Other links get their card when the pointer is on them. A fetch of some links does an action, for example a one-time sign-in link. The extras that are on add their own hosts." />
      <HostList hosts={st.settings.linkNoImages ?? []} setting="linkNoImages" label="Show no images for"
        tip="The X on the image of a card adds its host here." />
      <HostList hosts={st.settings.linkNoText ?? []} setting="linkNoText" label="Show no text for"
        tip="The X at the top of the text of a card adds its host here. A host with no images and no text shows no card." />
    </div>
    <div className="settings-group">
      <h3 className="cost-h">Handlers</h3>
      <p className="settings-help muted">The first handler that takes a link makes its card. Extras run only when you turn them on.</p>
      <div className="link-handlers">
        <div className="lh-row">
          <div className="lh-top"><span className="lh-title">Web pages</span><span className="lh-tag">Built in</span></div>
          <div className="lh-desc muted">The title, the description and the image of any other web page. The server gets the page with no cookies, and keeps the card for a day.</div>
        </div>
        {extras?.map((x) => (
          <div key={x.id} className={`lh-row${x.on ? ' on' : ''}`} data-pid={`extra-${x.id}`}>
            <label className="lh-top">
              <input type="checkbox" checked={x.on} onChange={() => void flip(x)} />
              <span className="lh-title">{x.title}</span>
              <span className="lh-tag">{x.source === 'user' ? 'Your extra' : 'Example extra'}</span>
              {x.on && !x.error && <span className={`lh-status ${x.status ? 'warn' : 'ok'}`}>{x.status ?? 'Ready'}</span>}
            </label>
            {x.description && <div className="lh-desc muted">{x.description}</div>}
            {x.error && <div className="lh-desc bad">It did not load: {x.error}</div>}
            {x.on && x.handlers.length > 0 && <ul className="lh-handlers">
              {x.handlers.map((h) => <li key={h.id}><span>{h.title}</span>{h.keep && <span className="muted"> · current for {h.keep}</span>}</li>)}
            </ul>}
            {x.on && x.prefetchHosts.length > 0 && <div className="lh-desc muted">Gets the cards in advance for {x.prefetchHosts.join(', ')}.</div>}
            <div className="lh-dir muted"><code>{shortPath(x.dir)}</code></div>
          </div>
        ))}
      </div>
      <p className="settings-help muted">
        To add your own, put a folder with an <code>index.ts</code> and an <code>extra.json</code> in <code>~/.codinger/extras/link-cards/</code>, or ask an agent to make one. <code>extras/README.md</code> in Codinger's folder explains how.
      </p>
    </div>
  </>
}
