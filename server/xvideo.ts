// The video of a post on X, for the player in a markdown document (web/src/components/MdDoc.tsx). The
// page plays the file in a <video>, so no script or cookie of X loads in it. The address of the file
// comes from X's public embed service (the one its embedded posts use), asked with a general user agent
// and no cookies; when it refuses, an extra can give the same data (Extra.xPost). This server sends the
// file on to the page (xVideoFile): X's video server refuses a request that has another site as its
// referrer, and so X does not see the user's address either.

import type http from 'node:http'
import { Readable } from 'node:stream'
import { extraXPost } from './extras.ts'

export type XVideo = { src: string; poster?: string; width?: number; height?: number }

const UA = 'Mozilla/5.0 (compatible; link-preview/1.0)'
const KEEP = 60 * 60_000, KEEP_NONE = 5 * 60_000
const cache = new Map<string, { at: number; p: Promise<XVideo | null> }>()

// The token that the embed service asks for, made from the post's id as X's own embed code makes it.
const tokenOf = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '')

export function xVideo(id: string): Promise<XVideo | null> {
  if (!/^\d{1,25}$/.test(id)) return Promise.resolve(null)
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < KEEP) return hit.p
  if (cache.size > 2000) cache.clear()
  const p = find(id).catch(() => null)
  cache.set(id, { at: Date.now(), p })
  // A miss (no video, a network error) is asked again sooner.
  void p.then((v) => { if (!v) cache.set(id, { at: Date.now() - KEEP + KEEP_NONE, p }) })
  return p
}

type Variant = { content_type?: string; bitrate?: number; url?: string }
async function find(id: string): Promise<XVideo | null> {
  const r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${tokenOf(id)}&lang=en`, {
    headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000),
  })
  if (!r.ok) await r.body?.cancel()
  const j = (r.ok ? await r.json() : await extraXPost(id)) as { mediaDetails?: { type?: string; media_url_https?: string; original_info?: { width?: number; height?: number }; video_info?: { variants?: Variant[] } }[] } | null
  const m = j?.mediaDetails?.find((x) => x.type === 'video' || x.type === 'animated_gif')
  const mp4 = (m?.video_info?.variants ?? []).filter((v) => v.content_type === 'video/mp4' && v.url?.startsWith('https://video.twimg.com/'))
  if (!m || !mp4.length) return null
  // The best file up to about 720p: enough for a column of text, and quick to start.
  const fit = mp4.filter((v) => (v.bitrate ?? 0) <= 2_500_000).sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0]
    ?? mp4.sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0))[0]
  return { src: fit.url!, poster: m.media_url_https, width: m.original_info?.width, height: m.original_info?.height }
}

// The file of a post's video, with ranges, so the player can seek. Only the file found for that post.
export async function xVideoFile(req: http.IncomingMessage, res: http.ServerResponse, post: string): Promise<void> {
  const v = await xVideo(post)
  if (!v) { res.writeHead(404).end(); return }
  // The fetch stops when the page closes the request (it seeks, or the player goes), not after a time.
  const stop = new AbortController()
  req.on('close', () => stop.abort())
  const range = req.headers.range
  const r = await fetch(v.src, { headers: { 'user-agent': UA, ...(range ? { range } : {}) }, signal: stop.signal })
  const head: Record<string, string> = { 'cache-control': 'private, max-age=3600' }
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const x = r.headers.get(k); if (x) head[k] = x }
  res.writeHead(r.status, head)
  if (!r.body) { res.end(); return }
  const body = Readable.fromWeb(r.body as never)
  body.on('error', () => res.destroy())
  body.pipe(res)
}
