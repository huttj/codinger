// Each session's critter as a small PNG, for the push notifications of that session: the page
// draws it and sends it to the session's machine, which adds it to each push (server/icons.ts).
// Chrome shows it; an iPhone shows the app's icon in its place.

import { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionMeta } from '../../shared/types.ts'
import { Mascot } from './components/Mascot.tsx'
import { localId, machineOf, state, urlOf } from './store.ts'
import { mfetch } from './e2e.ts'

const MAX = 2600  // characters of the data URL, so the push stays under the 4 KB that push services take

function png(meta: SessionMeta, size: number): Promise<string> {
  const svg = renderToStaticMarkup(<Mascot status="idle" fatigue={0} alert="idle" look={meta.look} size={size} />)
    .replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    .replace(/viewBox="[^"]*"/, 'viewBox="0 -6 18 18"')
    .replace(/height="[^"]*"/, `height="${size}"`)
    .replace(/width="[^"]*"/, `width="${size}"`)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = size
      const g = c.getContext('2d')!
      g.imageSmoothingEnabled = false
      g.drawImage(img, 0, 0, size, size)
      resolve(c.toDataURL('image/png'))
    }
    img.onerror = reject
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
  })
}

// What this page sent: a session's look changes its icon.
const sent = new Map<string, string>()

export function useCritterIcons(sessions: SessionMeta[]) {
  const connected = Object.values(state.machines).filter((m) => m.connected).map((m) => m.name).join('|')
  const key = sessions.filter((s) => s.kind === 'worker' && !s.archived).map((s) => `${s.id}=${JSON.stringify(s.look ?? {})}`).join('|')
  useEffect(() => {
    for (const s of sessions) {
      if (s.kind !== 'worker' || s.archived) continue
      // A machine that is off keeps its sessions in the sidebar: send its icons when it is back.
      const machine = machineOf(s.id)
      if (!state.machines[machine]?.connected) continue
      const look = JSON.stringify(s.look ?? {})
      if (sent.get(s.id) === look) continue
      sent.set(s.id, look)
      void (async () => {
        let url = await png(s, 64)
        if (url.length > MAX) url = await png(s, 40)
        if (url.length > MAX) return
        // No toast when it fails: a server older than this page has no icon route, and a push
        // without the icon still works.
        const r = await mfetch(urlOf(`/api/sessions/${localId(s.id)}/icon`, machine), {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ png: url }),
        })
        if (!r.ok) sent.delete(s.id)
      })().catch(() => sent.delete(s.id))
    }
  }, [key, connected])
}

// A critter as an SVG data URL, for a pill that names a session (an @ mention: mdlive.ts and util.ts).
// 18 by 18 units, without the saturate filter, which drew grey lines at its sides. The middle of
// all that the critter draws, hat and held thing too, is the middle of the image, so each critter
// sits in a pill by what it draws, as other icons do; the CSS puts the middle of the image on the
// middle of the capitals. With an odd number of rows of ink, the image starts on half a row.
// Two other rules were compared and rejected (2026-12-10): the body at the same place in each
// critter (a hat then looked 2 to 2.6px high), and the center of mass of the drawing. Before
// 2026-12-22 the start was a whole row (floor), which put each critter half a row to a row low.
// The tallest drawing (a wizard's hat, 18 rows) fits; a drawing taller than 18 rows would lose its top.
const urls = new Map<string, string>()
export function critterUrl(look: SessionMeta['look']): string {
  const key = JSON.stringify(look ?? {})
  let url = urls.get(key)
  if (!url) {
    const svg = renderToStaticMarkup(<Mascot status="idle" fatigue={0} alert="idle" look={look} size={18} />)
      .replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
      .replace(/ style="[^"]*"/, '')
      .replace(/height="[^"]*"/, 'height="18"')
    const ink = inkOf(svg)
    const top = Math.max(ink.y + ink.h - 18, Math.min(ink.y, ink.y + ink.h / 2 - 9))
    url = 'data:image/svg+xml,' + encodeURIComponent(svg.replace(/viewBox="[^"]*"/, `viewBox="0 ${top} 18 18"`))
    urls.set(key, url)
  }
  return url
}

// The rows of what an SVG draws, in its units (a hidden copy on the page measures it). A critter
// with no hat draws rows 2 to 12.
function inkOf(svg: string): { y: number; h: number } {
  const box = document.createElement('div')
  box.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden'
  box.innerHTML = svg
  document.body.append(box)
  try {
    const r = (box.firstElementChild as SVGSVGElement).getBBox()
    return r.height ? { y: r.y, h: r.height } : { y: 2, h: 10 }
  } catch { return { y: 2, h: 10 } } finally { box.remove() }
}
