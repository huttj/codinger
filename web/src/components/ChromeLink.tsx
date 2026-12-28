import { useState } from 'react'
import { api } from '../store.ts'
import { IconText } from './IconText.tsx'

// A chrome:// page: a page cannot open one, so Codinger opens it in Chrome (server/index.ts open-url).
// Where it cannot (not a Mac, a remote page), a click copies the address.
export function ChromeLink({ url, text }: { url: string; text: string }) {
  const [note, setNote] = useState('')
  const go = async () => {
    try { await api('/api/open-url', 'POST', { url }); setNote('Opened in Chrome') }
    catch { await navigator.clipboard.writeText(url).catch(() => {}); setNote('Copied: paste it in the address bar') }
    setTimeout(() => setNote(''), 2500)
  }
  return <><button className="link bl-value" onClick={() => void go()}><IconText text={text} /></button>{note && <span className="muted bl-flash"> {note}</span>}</>
}
