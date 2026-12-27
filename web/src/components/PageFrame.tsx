// The frame of an app or an artifact, with a spinner and what loads until the page has loaded. The page is
// on another origin, so this page hears only the end of its load, not how far it is: after a few seconds the
// time shows. What the page's own scripts load after that, only the page itself can show.

import { useEffect, useRef, useState } from 'react'

// since: when it began, if that was before this shows.
export function Loading({ what, since, over }: { what: string; since?: number; over?: boolean }) {
  const [from] = useState(Date.now)
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  const s = Math.max(0, Math.floor((Date.now() - (since ?? from)) / 1000))
  return (
    <div className={`page-loading${over ? ' over' : ''}`} role="status" data-pid="page-loading">
      <span className="page-spin" />
      <span>{what}…</span>
      <span className="page-loading-s" aria-hidden>{s >= 3 ? `${s} s` : ''}</span>
    </div>
  )
}

// A page that never says it loaded (a request that hangs) can be of use anyway.
const GIVE_UP = 60_000
// Until its page has loaded the frame is transparent: a browser paints a page that has no dark mode, or
// nothing in it yet, white. A slow page shows after this time anyway, with what it has so far (or its error).
const SHOW_AFTER = 6_000

export function PageFrame({ src, name, frameRef, sandbox }: { src: string; name: string; frameRef?: React.Ref<HTMLIFrameElement>; sandbox: string }) {
  // With an encrypted connection, the frame's first page gets a key, then goes to the page itself (sw/frame.ts).
  const pages = src.includes('/_codinger/start#') ? 2 : 1
  const loads = useRef(0)
  const [done, setDone] = useState(false)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    loads.current = 0
    setDone(false)
    setSlow(false)
    const t = setTimeout(() => setDone(true), GIVE_UP), u = setTimeout(() => setSlow(true), SHOW_AFTER)
    return () => { clearTimeout(t); clearTimeout(u) }
  }, [src])
  return (
    <div className="page-frame">
      <iframe ref={frameRef} className={`artifact-frame${done || slow ? '' : ' unseen'}`} aria-label={name} aria-busy={!done} sandbox={sandbox} src={src} onLoad={() => { if (++loads.current >= pages) setDone(true) }} />
      {!done && <Loading key={src} what={`Loading ${name}`} over />}
    </div>
  )
}
