// Artifacts (server/artifacts.ts) in the browser: the preview pane beside a session,
// the line each show_artifact call leaves in the conversation, the page that lists them
// all with the sessions that made them, and publishing to Prolifica. Artifacts run from
// a server on another port, so their scripts never share Codinger's origin.

import { LockedNote } from './Encryption.tsx'
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { picturesBy, publishNote, type Artifact, type PreviewTarget, type Visibility } from '../../../shared/artifacts.ts'
import { canReopen, sameApp, type AppStatus, type LocalApp } from '../../../shared/apps.ts'
import type { Block, Event, SessionMeta } from '../../../shared/types.ts'
import { LOCAL, newThingWs, wsShown, api, appSession, appSrc, artifactIn, artifactNamed, artifactsHidden, artifactsShown, artifactSrc, changed, currentWorkspace, editedAppsOf, globalId, loadEditedApps, hubLabel, idFrom, labelOf, localId, lockOf, machineList, machineOf, machineShown, readApp, select, setPanelKeep, setRemoteOn, showArchive, state, useStore, workspaces, wsOf } from '../store.ts'
import { browsersClick, ToSession } from './ToSession.tsx'
import { workspaceIn } from '../../../shared/workspaces.ts'
import { kTokens, timeAgo } from '../util.ts'
import { AppIcon, ArtifactIcon, LockedIcon, UnlockedIcon, AloneIcon, ArchiveBoxIcon, ArchiveRestoreIcon, BackIcon, PencilIcon, ChevronIcon, CommentIcon, GlobeIcon, HideLeftIcon, MoreIcon, MoreVIcon, OpenIcon, StarIcon, XIcon } from './Icons.tsx'
import { Reveal, Splitter, useWidth } from './Splitter.tsx'
import { ArtifactNotes, usePageChat } from './ArtifactNotes.tsx'
import { usePageRun } from './PageRun.ts'
import { useEscape } from '../escape.ts'
import { critterUrl } from '../critterIcon.tsx'
import { pressMenu, pressedClick } from '../pressMenu.ts'
import { cacheOf, money, moneyLong, pct, shareOf, usd } from '../cache.ts'
import { Select } from './Select.tsx'
import { FarMark } from './FarMark.tsx'
import { Loading, PageFrame } from './PageFrame.tsx'
import { sessionsOf, useArtifactMove } from './ArtifactMove.tsx'
import { archiveMatch, type Archived, type MenuItem } from './Sidebar.tsx'
import { ChatButton, chatLeft, chatOpen, folderOf, newChatKey, setChatOpen, useAppChatSession, useChatSession } from './ChatButton.tsx'
// The chat shows a session (SessionView.tsx), which imports this file: a static import makes a cycle.
const ArtifactChat = lazy(() => import('./ArtifactChat.tsx').then((m) => ({ default: m.ArtifactChat })))
const AppChat = lazy(() => import('./ArtifactChat.tsx').then((m) => ({ default: m.AppChat })))

const Svg = ({ size = 14, children }: { size?: number; children: React.ReactNode }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
)
export { ArtifactIcon }
// What Publish shows of the copy on Prolifica: who can see it, or that there is none.
const LockIcon = ({ size }: { size?: number }) => <Svg size={size}><rect x="3.5" y="7" width="9" height="6.5" rx="1.2" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" /></Svg>
const LinkIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M7 9a2.5 2.5 0 003.5 0l2-2a2.5 2.5 0 00-3.5-3.5l-.7.7" /><path d="M9 7a2.5 2.5 0 00-3.5 0l-2 2A2.5 2.5 0 007 12.5l.7-.7" /></Svg>
// Protected: it holds private data and cannot be published (not the lock of a private page).
const ShieldIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M8 1.75l5 1.9v3.9c0 3.1-2.1 5.4-5 6.7-2.9-1.3-5-3.6-5-6.7v-3.9z" /></Svg>
const UnpublishedIcon = ({ size }: { size?: number }) => <Svg size={size}><circle cx="8" cy="8" r="5.5" strokeDasharray="2.2 2" /></Svg>
const VIS_ICON: Record<Visibility, (p: { size?: number }) => React.ReactNode> = { public: GlobeIcon, unlisted: LinkIcon, private: LockIcon }
export const WideIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" /></Svg>
const InfoIcon = ({ size }: { size?: number }) => <Svg size={size}><circle cx="8" cy="8" r="5.75" /><path d="M8 7.25v3.75M8 5h.01" /></Svg>
export const NarrowIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M13 6.5H9.5V3M3 9.5h3.5V13M9.5 6.5L14 2M6.5 9.5L2 14" /></Svg>

export const SHOW_ARTIFACT = 'mcp__codinger__show_artifact'
const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads allow-modals'

function srcOf(target: Exclude<PreviewTarget, { app: string }>, a: Artifact | undefined, at: number): string | null {
  if ('url' in target) return target.url
  const v = target.v != null && target.v !== a?.latest ? `@${target.v}` : ''
  // The page tells the bridge which window holds it; t: a change to its files (or a show) loads it again.
  const name = a?.name ?? target.artifact
  return artifactSrc(`/${encodeURIComponent(localId(name))}${v}/?app=${encodeURIComponent(location.origin)}&t=${v ? 0 : a?.mtime ?? 0}-${at}`, machineOf(name))
}

// A Codinger page with only the artifact, and its chat (ArtifactWindow): what "Open in a new tab" opens.
export const windowUrl = (name: string, v?: number) => `${location.pathname}?window=artifact&a=${encodeURIComponent(name)}${v != null ? `&v=${v}` : ''}`

const showIn = (sid: string, target: PreviewTarget) => { state.preview = { ...state.preview, [sid]: { target, at: Date.now() } }; changed() }

// The page beside the chat of a session (ChatBody), by the session's id: a click on an artifact in
// that chat shows it on that page, as the preview pane does in the session view.
const hosts = new Map<string, (name: string, v?: number) => void>()

// Show an artifact in a session's preview pane (a click on its card or on a comment on it), and keep the
// layout (setPanelKeep); one already on view stays as it is.
export function showArtifactIn(sid: string, artifact: string, v?: number) {
  const host = hosts.get(sid)
  if (host) return host(artifact, v)
  const cur = state.preview[sid]?.target
  if (!cur || !('artifact' in cur) || cur.artifact !== artifact || cur.v !== v) showIn(sid, { artifact, v })
  setPanelKeep(sid, 'preview')
  changed()
}

// A local app that you opened (server/apps.ts), on an address of its own.
export function AppFrame({ id, at = 0 }: { id: string; at?: number }) {
  useStore()
  const s = appSession(id), a = s?.apps?.find((x) => x.id === id)
  const say = (t: string) => <div className="artifact-missing muted">{t}</div>
  if (!s || !a) return say('There is no such app now.')
  const m = machineOf(s.id)
  if (canReopen(s.apps, a)) return <ClosedApp key={id} s={s} a={a} />
  if (a.state !== 'open') return say(a.why ? `${a.name} is closed: ${a.why}.` : `${a.name} is not open.`)
  if ((a.encryptedOnly || s.encryptedOnly) && m && lockOf(m)?.lock !== 'locked') return <LockedNote what="app" title={a.name} machine={m} />
  return <RunningApp key={id} s={s} a={a} at={at} />
}

// A closed app: what the block of its session said when it asked (HoldCard.tsx: AppAsk), and your Open.
function ClosedApp({ s, a }: { s: SessionMeta; a: LocalApp }) {
  const [busy, setBusy] = useState(false)
  const open = async () => { setBusy(true); try { await api(`/api/sessions/${s.id}/app/${a.id}`, 'POST', { reopen: true }) } catch { /* shown */ } finally { setBusy(false) } }
  return (
    <div className="app-stopped" data-pid="app-closed">
      <b>{a.name} is closed{a.why ? `: ${a.why}` : ''}.</b>
      <span className="muted">{a.reason}</span>
      <span className="muted">Port {a.port} · {a.write ? 'can also change data' : 'read only (GET)'}{a.encryptedOnly ? ' · encrypted only' : ''}</span>
      {a.program && <span className="app-stopped-cmd muted">Program: <code>{a.program}</code></span>}
      {a.start && <span className="app-stopped-cmd muted">Start command: <code>{a.start.command}</code> in <code>{a.start.cwd}</code></span>}
      {!s.readOnly && <button className="primary" disabled={busy} onClick={() => void open()}>{busy ? 'Opening…' : 'Open'}</button>}
    </div>
  )
}

// If the app runs: asked when it shows, and again while the page is on view (each second during a start).
// null: not known yet, and also when the machine does not answer: then the frame says what is wrong.
// run: changes when the app stops or starts; then it asks at once.
function useAppStatus(sid: string, id: string, run: string) {
  const [status, setStatus] = useState<AppStatus | null>(null)
  const fast = !!status && !status.running && !!status.task && !status.task.ended && !status.task.stopped
  useEffect(() => {
    let gone = false, timer = 0, first = true
    const ask = async () => {
      if (first || !document.hidden) { const r = await readApp(sid, id); if (!gone) setStatus((x) => r ?? x ?? { running: true }) }
      first = false
      if (!gone) timer = window.setTimeout(ask, fast ? 1000 : 8000)
    }
    timer = window.setTimeout(ask, fast ? 1000 : 0)
    return () => { gone = true; clearTimeout(timer) }
  }, [sid, id, fast, run])
  return [status, setStatus] as const
}

// The app in its frame; when it does not run, its start. An app that stops while you look at it keeps its
// page, with the start in a line above it.
function RunningApp({ s, a, at }: { s: SessionMeta; a: LocalApp; at: number }) {
  const st = useStore()
  const [status, setStatus] = useAppStatus(s.id, a.id, `${a.task} ${a.off}`)
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(false)
  // You stopped it: its page goes, and a start loads it again.
  const off = a.off === 'stop'
  useEffect(() => { if (off) setShown(false); else if (status?.running) setShown(true) }, [status?.running, off])
  const src = appSrc(a.id)
  if (!src && st.web && !location.hostname.startsWith('web.')) return <div className="artifact-missing muted">Local apps show only at the address of the hub that starts with “web.”. Open this page there.</div>
  const m = machineOf(s.id)
  if (!src || !status) return <Loading what={m ? `Connecting to ${labelOf(m)}` : `Looking for ${a.name}`} />
  const start = async () => { setBusy(true); try { setStatus(await api<AppStatus>(`/api/sessions/${s.id}/app/${a.id}`, 'POST', { start: true })) } catch { /* shown */ } finally { setBusy(false) } }
  const t = status.task, starts = !!t && !t.ended && !t.stopped
  const button = a.start && !s.readOnly && !starts && <button className="primary" disabled={busy} onClick={() => void start()}>Start</button>
  const say = starts ? `${a.name} starts…` : `${a.name} does not run.`
  const frame = <PageFrame key={`${src}${at}`} name={a.name} sandbox={SANDBOX} src={src} />
  if (status.running && !off) return frame
  if (shown && !off) return <><div className="artifact-version">{say}{button}</div>{frame}</>
  if (starts) return <Loading what={`${a.name} starts`} since={m ? undefined : t.started} />
  return (
    <div className="app-stopped" data-pid="app-stopped">
      <b>{say}</b>
      {t?.ended && !t.stopped && <span className="muted">Its last start ended{t.code != null ? ` with exit code ${t.code}` : ''}.</span>}
      {t?.tail && !t.stopped && <pre>{t.tail}</pre>}
      {a.start ? <code className="app-stopped-cmd muted">{a.start.command}</code> : <span className="muted">It has no start command. Ask its session to start it, and to open it again with one.</span>}
      {button}
    </div>
  )
}
export const appUrl = (id: string) => `${location.pathname}?window=app&a=${encodeURIComponent(id)}`
export function AppWindow({ id }: { id: string }) {
  useStore()
  const s = appSession(id), a = s?.apps?.find((x) => x.id === id)
  useEffect(() => { document.title = a?.name ?? 'App' }, [a?.name])
  return <div className="artifact-window">{s ? <AppBody s={s} id={id} onOpen={(n, v) => location.assign(windowUrl(n, v))} /> : <AppFrame id={id} />}</div>
}
// The open apps that a session's preview pane lists: its own first, then those whose files it changed, then
// those of the other sessions in its workspace.
function appsFor(sid: string): { s: SessionMeta; a: LocalApp }[] {
  const me = state.sessions.find((s) => s.id === sid)
  if (!me) return []
  const edited = editedAppsOf(sid), others = openIn(state.sessions.filter((s) => s !== me)), did = (x: AppEntry) => edited.includes(x.a.id)
  return [...openIn([me]), ...others.filter(did), ...others.filter((x) => !did(x) && wsOf(x.s) === wsOf(me))]
}
// If the session worked on the app: it opened it, or changed its files.
const isMine = (sid: string, x: AppEntry) => x.s.id === sid || editedAppsOf(sid).includes(x.a.id)
// Asks which open apps the session changed: when it shows, after each of its turns, and when an app opens or closes.
export function useEditedApps(sid: string, working: boolean) {
  const open = openIn(state.sessions.filter((s) => machineOf(s.id) === machineOf(sid))).map((x) => x.a.id).join()
  useEffect(() => { if (open && !working) void loadEditedApps(sid) }, [sid, working, open])
}
const openIn = (list: SessionMeta[]) => list.flatMap((s) => (s.apps ?? []).filter((a) => a.state === 'open').map((a) => ({ s, a })))
// Those of the workspace on view, for the Artifacts page, then the closed ones that you can open again: one
// entry for each app (sameApp), its newest. An app stays open when its session is archived.
export const appsShown = () => appEntries().filter((x) => !x.a.archived)
// With the archived ones: an older entry of an archived app does not take its place in the list.
const appEntries = () => appEntriesOf(state.sessions.filter((s) => wsShown(wsOf(s)) && machineShown(machineOf(s.id))))
export const appEntriesOf = (list: SessionMeta[]): AppEntry[] => {
  const out = openIn(list)
  const closed = list.flatMap((s) => (s.apps ?? []).filter((a) => canReopen(s.apps, a)).map((a) => ({ s, a }))).sort((x, y) => y.a.ts - x.a.ts)
  for (const x of closed) if (!out.some((o) => isSame(o, x))) out.push(x)
  return out
}
export type AppEntry = { s: SessionMeta; a: LocalApp }
const isSame = (x: AppEntry, y: AppEntry) => machineOf(x.s.id) === machineOf(y.s.id) && sameApp(x.a, y.a, x.s === y.s)
// The entry on view. After a newer request took its place, that one.
function appOnView(apps: AppEntry[], view: string | null | undefined): AppEntry | undefined {
  if (!view?.startsWith('app:')) return
  const id = view.slice(4), s = appSession(id), a = s?.apps?.find((x) => x.id === id)
  return apps.find((x) => x.a.id === id) ?? (s && a && apps.find((x) => isSame(x, { s, a })))
}
// If the apps in the list run: asked when the page shows them (the answer sets "off").
export function useAppsOff(apps: AppEntry[]) {
  const ids = apps.filter((x) => x.a.state === 'open').map((x) => x.a.id).join()
  useEffect(() => { for (const x of apps) if (x.a.state === 'open') void readApp(x.s.id, x.a.id) }, [ids])
}
const appLine = (s: SessionMeta, a: LocalApp) => [labelOf(machineOf(s.id)), `port ${a.port}`, a.encryptedOnly && 'encrypted only', a.state !== 'open' ? 'closed' : a.off && 'stopped']
export const showApp = (sid: string, id: string) => { showIn(sid, { app: id }); setPanelKeep(sid, 'preview'); changed() }

// No title attribute: the browser shows it as a tooltip over the whole page.
// inline: in a message, as tall as a page there (.media-frame).
export function ArtifactFrame({ target, at = 0, hidden, inline, frameRef }: { target: PreviewTarget; at?: number; hidden?: boolean; inline?: boolean; frameRef?: React.Ref<HTMLIFrameElement> }) {
  const st = useStore()
  if ('app' in target) return hidden ? null : <AppFrame id={target.app} at={at} />
  const a = 'artifact' in target ? artifactNamed(target.artifact) : undefined
  if ('artifact' in target && !a) {
    const m = machineOf(target.artifact), from = m ? st.machines[m] : machineList()[0]
    if (m && !from?.connected) return hidden ? null : <div className="artifact-missing muted">{labelOf(m)} is not connected.</div>
    if (!from?.artifactsPort) return null
    return <div className="artifact-missing muted">There is no artifact “{localId(target.artifact)}” now.</div>
  }
  if (a?.locked) return hidden ? null : <LockedNote what="artifact" title={a.title} machine={machineOf(a.name)} />
  const src = srcOf(target, a, at)
  if (!src && !st.web) return hidden ? null : <Loading what={`Connecting to ${labelOf(machineOf(a?.name ?? ''))}`} />
  if (!src) return hidden ? null : <div className="artifact-missing muted">{hubLabel().startsWith('web.') ? `Artifacts show through ${hubLabel()} only. Open this page there.` : 'Artifacts show only at the address of the hub that starts with “web.”. Open this page there.'}</div>
  if (!hidden && !inline) return <PageFrame frameRef={frameRef} name={a?.title ?? 'the page'} sandbox={SANDBOX} src={src} />
  return <iframe ref={frameRef} className={hidden ? 'artifact-check' : 'media-frame'} aria-label={a?.title ?? 'Preview'} sandbox={SANDBOX} src={src} aria-hidden={hidden} tabIndex={hidden ? -1 : undefined} />
}

// ![caption](artifact:<name>@<n>) in a message: a card, not the page itself (a page in a
// message was too narrow to use). A click opens that version in the preview pane; its other
// button opens it in a new window.
// said: the artifact's name as the session's agent wrote it.
export function ArtifactCard({ sid, name: said, v, caption }: { sid: string; name: string; v?: number; caption: string }) {
  const st = useStore()
  const name = idFrom(machineOf(sid), said)
  const a = st.artifacts.find((x) => x.name === name)
  const tab = a && !st.share && windowUrl(name, v)
  const title = caption.trim() || a?.title || said
  // A published transcript has no preview pane.
  const pane = !st.share && !!a
  const host = hosts.has(sid)
  return (
    <div className={`artifact-card${a ? '' : ' missing'}`}>
      <button className="artifact-card-main" disabled={!pane} onClick={() => showArtifactIn(sid, name, v)}>
        <span className="artifact-card-icon"><ArtifactIcon size={16} /></span>
        <span className="artifact-card-text">
          <span className="artifact-card-title">{title}</span>
          <span className="artifact-card-sub">
            {!a ? `There is no artifact “${said}” now.` : <>{caption.trim() && a.title !== title ? `${a.title} · ` : ''}{v != null ? `version ${v}${v === a.latest ? ' (latest)' : ''}` : 'latest version'}</>}
          </span>
        </span>
        {pane && <span className="artifact-card-act">{host ? 'Show it' : 'Open in the pane'}</span>}
      </button>
      {tab && <a className="icon-btn" data-tip="Open in a new window" aria-label="Open in a new window" href={tab} target="_blank" rel="noreferrer"><OpenIcon size={14} /></a>}
    </div>
  )
}

// When an agent shows an artifact, a hidden copy loads it once, so show_artifact can
// report its script errors even when no pane shows it.
// Only one tab of this browser loads it: Chrome runs the artifact frames of all tabs in one
// process, and a heavy page loaded in many tabs at once made that process hang (every pane
// was then blank). A lock picks the tab; a visible tab asks first, so it usually gets it.
// Without the Web Locks API (a page that is not a secure context), only a visible tab loads it.
const CHECK_LOCK = 'codinger-artifact-check'
export function ArtifactCheck() {
  const st = useStore()
  const [show, setShow] = useState<{ name: string; at: number } | null>(null)
  const last = Object.values(st.preview).reduce<{ target: PreviewTarget; at: number } | null>((m, p) => !m || p.at > m.at ? p : m, null)
  useEffect(() => {
    if (!last || !('artifact' in last.target) || last.target.v != null || Date.now() - last.at > 5000) return
    const next = { name: last.target.artifact, at: last.at }
    const visible = document.visibilityState === 'visible'
    let over = false, release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const take = () => {
      if (!navigator.locks) { if (visible) setShow(next); return }
      void navigator.locks.request(CHECK_LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock || over) return
        setShow(next)
        await held
      })
    }
    const ask = setTimeout(take, visible ? 50 : 1000)
    const end = setTimeout(() => { over = true; release(); setShow(null) }, 12_000)
    return () => { over = true; clearTimeout(ask); clearTimeout(end); release(); setShow(null) }
  }, [last?.at])
  return show ? <ArtifactFrame key={show.at} target={{ artifact: show.name }} at={show.at} hidden /> : null
}

// The line a show_artifact call leaves in the conversation: which artifact, which version. A click shows that version.
export function ArtifactLine({ sid, b, result }: { sid: string; b: Extract<Block, { type: 'tool_use' }>; result?: Extract<Event, { t: 'tool_result' }> }) {
  const st = useStore()
  const url = typeof b.input?.url === 'string' ? b.input.url : null
  const said = String(b.input?.name ?? ''), name = idFrom(machineOf(sid), said)
  const a = st.artifacts.find((x) => x.name === name)
  const t = a?.edits.find((e) => e.tool === b.id)
  const first = a?.edits.find((e) => e.show) === t && !!t
  const failed = !!result && (result.isError || !result.text.startsWith('Shown'))
  const open = () => { const host = !url && hosts.get(sid); if (host) host(name, t?.v); else { setPanelKeep(sid, 'preview'); showIn(sid, url ? { url } : { artifact: name, v: t?.v }) } }
  return (
    <div className={`tool codinger-line artifact-line${failed ? ' err' : ''}${result ? '' : ' running'}`}>
      {/* A published transcript has no preview pane. */}
      <button className={`tool-line${st.share ? ' static' : ''}`} onClick={st.share ? undefined : open} title={st.share ? undefined : failed ? result!.text : 'Show it in the preview pane'}>
        <span className="tool-icon"><ArtifactIcon size={13} /></span>
        <span className="tool-name">{url ? 'Preview' : first ? 'New artifact' : 'Artifact'}</span>
        <span className="tool-sum">
          {url ?? a?.title ?? said}
          {t?.v != null && <span className="muted"> · version {t.v}{t.v === a?.latest ? ' (latest)' : ''}</span>}
          {failed && <span> · {result!.text.split('\n')[0]}</span>}
        </span>
      </button>
    </div>
  )
}

// Publish an artifact to Prolifica: its data files, then its page. Later publishes make new
// versions there. Before the first publish, Connect connects Codinger to Prolifica (one approval
// in the browser). v: the version on view (none: the artifact as it is now), which is what goes up.
// Protect locks it (a.protected), so that it cannot be published: then Publish shows grayed, and
// its menu says why and has Unlock. Locking a published artifact asks whether to delete it from Prolifica.
export function PublishControl({ a, v }: { a: Artifact; v?: number }) {
  const st = useStore()
  const machine = machineOf(a.name), prolifica = st.machines[machine]?.prolifica
  // The approval comes back to an address on the artifact's own machine, which only a browser there reaches.
  const here = st.web || !machine
  const [open, setOpen] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [vis, setVis] = useState<Visibility>(a.published?.visibility ?? 'public')
  // null: you did not edit it, so what the versions changed goes up.
  const [note, setNote] = useState<string | null>(null)
  const [replace, setReplace] = useState(false)
  // Screenshots of the changes. null: you did not choose, so on when a session is there to take them.
  const [pictures, setPictures] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<string[] | null>(null)
  // A question in the menu before it locks (purge: delete it from Prolifica too?), unlocks, or
  // deletes the page of a locked artifact from Prolifica (remove), or before a publish wakes an old session
  // for the screenshots (taker). said: what that did, or its error.
  const [ask, setAsk] = useState<'purge' | 'unlock' | 'remove' | 'taker' | null>(null)
  const [said, setSaid] = useState<{ text: string; err?: boolean } | null>(null)
  const locked = !!a.protected
  // A click outside closes it, but not while it works. What you typed stays for the next time.
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open || busy) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    // A click in the artifact (a frame) sends no event here: the frame takes the focus. Another window does not close it.
    const away = () => { if (document.activeElement instanceof HTMLIFrameElement) setOpen(false) }
    document.addEventListener('mousedown', down)
    window.addEventListener('blur', away)
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('blur', away) }
  }, [open, busy])
  // Back from approving: go on to publishing.
  useEffect(() => { if (waiting && prolifica) { setWaiting(false); setOpen(true) } }, [waiting, !!prolifica])
  const p = a.published
  const local = v ?? a.latest
  // Already there: an old version that went up before, or the artifact unchanged since the last publish.
  const upAs = p && (v != null ? p.history?.find((h) => h.local === v)?.version : p.mtime >= a.mtime ? p.version : undefined)
  // Only who can see it changes: the version on view is there already.
  const onlyVis = upAs != null
  // Who takes the screenshots. To wake an archived session, or one whose cache expired, is a
  // question when you publish: a new session needs only the page.
  const taker = picturesBy(a, (sid) => st.sessions.find((s) => s.id === sid))
  const cache = taker && cacheOf(taker, Date.now())
  const weekly = cache ? shareOf(cache.dollars.cold, 'week') : null
  const askWho = !!taker && (taker.archived || (taker.status !== 'working' && cache!.blocked))
  const shots = pictures ?? !!taker
  const auto = publishNote(a, local, replace)
  const press = () => {
    if (!open) { setVis(p?.visibility ?? 'public'); setAsk(null); setSaid(null) }
    setOpen(!open)
  }
  const connect = async () => {
    setOpen(false)
    const { url } = await api<{ url: string }>('/api/prolifica/connect', 'POST', undefined, machine)
    setWaiting(true)
    window.open(url, '_blank')
  }
  // A publish runs on the server: the dialog closes, and PublishToasts follows it.
  const go = async (by?: 'new' | 'old') => {
    if (!onlyVis && shots && askWho && !by) return setAsk('taker')
    setBusy(true)
    try {
      if (onlyVis) setMade((await api<{ madePublic: string[] }>(`/api/artifacts/${encodeURIComponent(a.name)}/visibility`, 'POST', { visibility: vis })).madePublic)
      else { setMade(null); await api(`/api/artifacts/${encodeURIComponent(a.name)}/publish`, 'POST', { visibility: vis, note: note ?? undefined, v, replace: replace && (!!p || !!a.isle), pictures: shots && (by === 'new' || !taker ? 'new' : true) }) }
      setNote(null); setPictures(null); setAsk(null); setOpen(false)
    } finally { setBusy(false) }
  }
  // Lock or unlock it. purge: delete what went up before from Prolifica first.
  const protect = async (on: boolean, purge = false) => {
    setBusy(true); setSaid(null)
    try {
      const r = await api<{ removed?: { page: boolean; data: number; kept: string[] } }>(`/api/artifacts/${encodeURIComponent(a.name)}/protect`, 'POST', { on, purge })
      setAsk(null)
      const d = r.removed
      if (d) setSaid({ text: `Deleted from Prolifica: ${d.page ? 'the page with all its versions' : 'no page (it was gone already)'}, and ${d.data} data ${d.data === 1 ? 'file' : 'files'}.${d.kept.length ? ` ${d.kept.length} ${d.kept.length === 1 ? 'file stays there because another page shows it' : 'files stay there because other pages show them'}: ${d.kept.join(', ')}.` : ''}` })
    } catch (e) { setSaid({ text: (e as Error).message, err: true }) }
    finally { setBusy(false) }
  }
  const running = !!a.publishing && !a.publishing.done && !a.publishing.error
  const VisIcon = VIS_ICON[p?.visibility ?? 'public']
  const where = p && <div className="publish-there small">
    <a href={p.url} target="_blank" rel="noreferrer">Prolifica v{p.version} <OpenIcon size={11} /></a>
    <span className="muted"> · {p.visibility} · published {timeAgo(p.at)}{p.mtime < a.mtime ? ' · changed since' : ''}</span>
  </div>
  const saidLine = said && <div className={`small${said.err ? ' publish-err' : ''}`}>{said.text}</div>
  return (
    <span className="publish" ref={box}>
      {/* Its icon: who can see the copy on Prolifica, a dashed circle when there is none, or a shield when it is protected. The link to it is in the menu. */}
      <button className={`publish-btn${locked ? ' locked' : p ? ` ${p.visibility}` : ' none'}`} aria-disabled={locked || undefined} disabled={running} onClick={press}
        data-tip={locked ? undefined : p ? `On Prolifica as v${p.version} (${p.visibility}). Publish or open it` : 'Not published. Publish to Prolifica'}>
        {locked ? <ShieldIcon size={13} /> : p ? VisIcon({ size: 13 }) : <UnpublishedIcon size={13} />}{waiting ? 'Approve in the browser…' : running ? 'Publishing…' : 'Publish'}
      </button>
      {open && locked && (
        <div className="publish-pop">
          <div className="publish-locked"><ShieldIcon size={14} /><span>This artifact is protected. It cannot be published. Unlock to publish.</span></div>
          {p && <>
            {where}
            <div className="small">It went to Prolifica before it was locked, and it is still there.</div>
          </>}
          {saidLine}
          {ask === 'unlock' && <div className="small">Unlock it? Then it can go to Prolifica again, with its data.</div>}
          {ask === 'remove' && <div className="small">Delete the page from Prolifica, with all its versions and its data files?</div>}
          <div className="publish-foot">
            <span />
            {ask ? <>
                <button className="link" onClick={() => setAsk(null)}>Cancel</button>
                {ask === 'unlock'
                  ? <button className="primary" disabled={busy} onClick={() => void protect(false)}>{busy ? 'Unlocking…' : 'Unlock'}</button>
                  : <button className="danger" disabled={busy} onClick={() => void protect(true, true)}>{busy ? 'Deleting…' : 'Delete from Prolifica'}</button>}
              </>
              : <>
                {p && <button className="link" onClick={() => { setSaid(null); setAsk('remove') }}>Delete from Prolifica</button>}
                <button className="link" onClick={() => setOpen(false)}>Close</button>
                <button onClick={() => { setSaid(null); setAsk('unlock') }}>Unlock</button>
              </>}
          </div>
        </div>
      )}
      {open && !locked && ask === 'purge' && (
        <div className="publish-pop">
          <div className="small">This artifact went to Prolifica before. Delete it from there too?</div>
          {where}
          <div className="muted small">This deletes the page with all its versions, and the data files it showed. The artifact here stays as it is.</div>
          {saidLine}
          <div className="publish-foot">
            <button className="link" onClick={() => setAsk(null)}>Cancel</button>
            <button disabled={busy} onClick={() => void protect(true)}>Keep it there</button>
            <button className="danger" disabled={busy} onClick={() => void protect(true, true)}>{busy ? 'Deleting…' : 'Delete it'}</button>
          </div>
        </div>
      )}
      {open && !locked && ask === 'taker' && taker && cache && (
        <div className="publish-pop">
          <div>Take the screenshots in a new session?</div>
          <div className="muted small">“{taker.title}” made this artifact, but {taker.archived ? 'it is archived' : 'its cache expired'}.{cache.cold && taker.context.used > 0 && ` To reopen it costs ${[state.money !== 'week' || weekly == null ? moneyLong(cache.dollars.cold) : '', weekly == null ? '' : `${weekly < 0.1 ? 'less than 0.1%' : pct(weekly)} of your weekly limit`].filter(Boolean).join(', or ')}.`}</div>
          <div className="publish-foot">
            <button className="link" disabled={busy} onClick={() => setAsk(null)}>Back</button>
            <button disabled={busy} onClick={() => void go('old')}>Reopen it</button>
            <button className="primary" disabled={busy} onClick={() => void go('new')}>New session</button>
          </div>
        </div>
      )}
      {open && !locked && !ask && !prolifica && (
        <div className="publish-pop">
          <div className="small">{here ? 'Connect Codinger to Prolifica first: one approval in the browser.' : `Connect Codinger on ${labelOf(machine)} to Prolifica first, in a browser on that machine.`}</div>
          {saidLine}
          <div className="publish-foot">
            <button className="link publish-protect" disabled={busy} onClick={() => void protect(true)} data-tip="Lock it, so that it cannot be published"><ShieldIcon size={12} />Protect</button>
            <button className="link" onClick={() => setOpen(false)}>Cancel</button>
            {here && <button className="primary" onClick={() => void connect()}>Connect</button>}
          </div>
        </div>
      )}
      {open && !locked && !ask && prolifica && (
        <div className="publish-pop">
          {where}
          <div className="small">{upAs != null
            ? `v${local} is on Prolifica already, as v${upAs}.${vis !== p!.visibility ? ' This changes only who can see the page.' : ''}`
            : p && replace ? `This replaces v${p.version} of the page on Prolifica with v${local} here. Earlier versions there stay as they are.`
            : p ? `This makes v${p.version + 1} of the page on Prolifica, from v${local} here. v${p.version} there stays as it is, with its data.`
            : a.isle && replace ? `This replaces the latest version of the isle ${a.isle} on Prolifica with v${local} here. Earlier versions there stay as they are.`
            : a.isle ? `This makes the next version of the isle ${a.isle} on Prolifica, from v${local} here. If that isle is not yours, it makes a new page with the isle as its parent.`
            : `This makes a new page on Prolifica, from v${local} here.`}</div>
          <label>Who can see it
            <Select<Visibility> value={vis} onChange={setVis} options={[{ value: 'public', label: 'Public: listed, anyone can remix' },
              { value: 'unlisted', label: 'Unlisted: anyone with the link' }, { value: 'private', label: 'Private: only you' }]} />
          </label>
          {vis !== 'private' && <div className="muted small">Its data goes up with it and is {vis === 'public' ? 'public' : 'visible to anyone with the link'} too.</div>}
          {(p || a.isle) && upAs == null && <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> {p ? `Replace v${p.version}` : 'Replace its latest version'}</label>}
          {(p || a.isle || a.remix) && !onlyVis && <label>What changed
            <textarea rows={3} maxLength={2000} value={note ?? auto.text} placeholder="For the version history" onChange={(e) => setNote(e.target.value)} />
            {auto.onto && <span className="muted small">This goes after the note that the replaced version has on Prolifica.</span>}
          </label>}
          {!onlyVis && <label className="check"><input type="checkbox" checked={shots} onChange={(e) => setPictures(e.target.checked)} /> Include screenshots of {p || a.isle || a.remix ? 'the changes' : 'its features'}</label>}
          {!onlyVis && !taker && <div className="muted small">No session that worked on this artifact is left, so a new session would take them.</div>}
          {!onlyVis && taker && shots && <div className="muted small">{askWho ? 'An agent' : `The session “${taker.title}”`} takes and checks them after the page is up.</div>}
          {saidLine}
          <div className="publish-foot">
            <button className="link publish-protect" disabled={busy} onClick={() => p ? setAsk('purge') : void protect(true)} data-tip="Lock it, so that it cannot be published"><ShieldIcon size={12} />Protect</button>
            <span className="muted small">{prolifica.handle ? `As @${prolifica.handle}` : ''}</span>
            <button className="link" onClick={() => setOpen(false)}>Cancel</button>
            <button className="primary" disabled={busy || (onlyVis && vis === p!.visibility)} onClick={() => void go()}>{busy ? 'Publishing…' : onlyVis ? `Make it ${vis}` : p && replace ? `Replace v${p.version}` : p ? `Publish v${p.version + 1}` : a.isle && replace ? 'Replace latest' : a.isle ? 'Publish next version' : 'Publish'}</button>
          </div>
        </div>
      )}
      {made && made.length > 0 && <span className="muted small" title={made.join('\n')}>{made.length} data {made.length === 1 ? 'file is' : 'files are'} public now</span>}
    </span>
  )
}

// Ask on a failed publish: the error goes to the newest session that made a version of the
// artifact, else the newest one that showed it or ran in its folder, else a new session where the
// artifact was made (ArtifactChat.tsx: madeIn), else in its folder. That session then shows, and
// the notice closes.
async function askAbout(a: Artifact, error: string) {
  // ArtifactChat.tsx imports SessionView.tsx, which imports this file: a static import makes a cycle.
  const { relatedSessions, madeIn } = await import('./ArtifactChat.tsx')
  const dir = folderOf(a)
  const related = relatedSessions(a, state.sessions)
  let id = (related.find((x) => x.why.startsWith('made')) ?? related[0])?.s.id
  if (!id) {
    const cwd = madeIn(a, state.sessions) || dir
    if (!cwd) return
    id = globalId(machineOf(a.name), (await api<SessionMeta>('/api/sessions', 'POST', { cwd, title: a.title, workspace: newThingWs(a.workspaces?.[0]) }, machineOf(a.name))).id)
  }
  await api(`/api/sessions/${id}/send`, 'POST', { parts: [{ kind: 'text', text: `Codinger could not publish the artifact “${a.title}” (\`${dir}\`) to Prolifica:\n\n> ${error.replace(/\n/g, '\n> ')}\n\nFind the cause and fix it if you can. I will publish it again after that.`, images: [] }] })
  void api(`/api/artifacts/${encodeURIComponent(a.name)}/publishing`, 'DELETE')
  select(id)
}

// A notice for each publish that runs, or ended and was not closed: the step it does now and a
// bar. It stays until the user closes it, so the result is not missed.
export function PublishToasts() {
  const st = useStore()
  return <>{st.artifacts.filter((a) => a.publishing).map((a) => {
    const p = a.publishing!
    const ended = !!(p.done || p.error)
    return (
      <div key={`${a.name}:${p.at}`} className={`publish-toast${p.error ? ' err' : ''}`} role="status">
        <div className="publish-toast-head">
          <b>{p.error ? `Could not publish ${a.title}` : p.done ? `Published ${a.title}` : `Publishing ${a.title}`}</b>
          {ended && <button className="icon-btn" aria-label="Close" onClick={() => void api(`/api/artifacts/${encodeURIComponent(a.name)}/publishing`, 'DELETE')}><XIcon size={12} /></button>}
        </div>
        {p.error ? <>
              <div className="small">{p.error}</div>
              <div className="publish-toast-foot"><button className="primary" onClick={() => void askAbout(a, p.error!)}>Ask</button></div>
            </>
          : p.done ? <div className="small">It is v{p.done.version} on Prolifica. <a href={p.done.url} target="_blank" rel="noreferrer">Open it <OpenIcon size={10} /></a>
              {p.done.madePublic.length > 0 && <div className="muted">{p.done.madePublic.length} data {p.done.madePublic.length === 1 ? 'file is' : 'files are'} public now.</div>}
              {p.done.pictures && <div><button className="link" onClick={() => select(globalId(machineOf(a.name), p.done!.pictures!))}>See who takes the screenshots</button></div>}</div>
          : <>
              <div className="small muted">{p.step}…</div>
              <div className="publish-bar"><span style={{ width: `${Math.max(4, (p.n / p.of) * 100)}%` }} /></div>
            </>}
      </div>
    )
  })}</>
}

// A small menu in place of a native select: the current choice on a button, the choices below it.
// short: what the button says when it is chosen (the label by default). icon: before the label.
// sep: a line after the choice, between it and the next ones. label: text, or a row of columns
// (the version menu's); then short says what the button shows.
// As a native menu: press, drag to a choice and release to pick it; a click opens the list (pressMenu.ts).
type Choice<T> = { value: T; label: React.ReactNode; sub?: string; short?: string; star?: boolean; icon?: React.ReactNode; sep?: boolean }
export function Picker<T>({ value, choices, onPick, label, className }: { value: T; choices: Choice<T>[]; onPick(v: T): void; label: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [open])
  const cur = choices.find((c) => c.value === value)
  // A menu that would go past the right edge of the window opens to the left of the button's end.
  const menu = useRef<HTMLDivElement>(null)
  const [end, setEnd] = useState(false)
  useLayoutEffect(() => {
    if (!open) { setEnd(false); return }
    const r = menu.current?.getBoundingClientRect()
    if (r && r.right > window.innerWidth - 4) setEnd(true)
  }, [open])
  const pressed = useRef(false)
  const press = (e: React.PointerEvent) => {
    if (open) return
    pressMenu(e, { box: box.current, button: '.picker-btn', pressed, open: () => setOpen(true), close: () => setOpen(false) })
  }
  return (
    <div className={`menu-wrap picker${className ? ' ' + className : ''}`} ref={box}>
      <button className={`picker-btn${open ? ' on' : ''}`} aria-label={label} aria-expanded={open} onPointerDown={press} onClick={() => { if (!pressedClick(pressed)) setOpen(!open) }}>
        <span className="picker-label">{cur?.short ?? cur?.label ?? label}</span><ChevronIcon size={11} className="picker-caret" />
      </button>
      {open && (
        <div ref={menu} className={`menu picker-menu${end ? ' end' : ''}`} role="listbox">
          {choices.map((c, i) => (
            <Fragment key={i}>
              <button role="option" aria-selected={c.value === value} className={c.value === value ? 'on' : ''} onClick={() => { setOpen(false); onPick(c.value) }}>
                <span className="picker-main">{c.star && <span className="picker-star"><StarIcon size={11} /></span>}{c.icon}{c.label}</span>{c.sub && <span className="picker-sub">{c.sub}</span>}
              </button>
              {c.sep && i < choices.length - 1 && <div className="picker-sep" role="separator" />}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}

// Which version shows: the latest (the artifact as it is now) or any one kept, newest first,
// each with when and what it changed.
function VersionPicker({ a, v, onPick }: { a: Artifact; v?: number; onPick(v?: number): void }) {
  if (!a.versions?.length) return null
  const on = (n: number) => { const h = a.published?.history?.find((x) => x.local === n); return h && `Prolifica v${h.version}` }
  const choices = [...a.versions].reverse().map((x) => ({
    value: x.n === a.latest ? 0 : x.n,
    // "v37 · 46m" at the left, the age in gray, and the cost at the right edge. Then what it changed.
    // The newest is at the top: it needs no word.
    label: <span className="version-row"><span>v{x.n}<span className="version-age">· {timeAgo(x.at).replace(/^just /, '').replace(/ ago$/, '')}</span></span><span>{a.cost?.versions[x.n] ? costLabel(a.cost.versions[x.n]) : ''}</span></span>,
    short: `v${x.n}`,
    sub: [x.note, on(x.n)].filter(Boolean).join(' · '),
  }))
  return <Picker label="Version" className="version-picker" value={v != null && v !== a.latest ? v : 0} choices={choices} onPick={(n) => onPick(n || undefined)} />
}

// An old version is showing: say so, with the way back to the artifact as it is now.
function VersionBar({ a, v, onLatest }: { a: Artifact; v: number; onLatest(): void }) {
  if (v === a.latest) return null
  return <div className="artifact-version">Version {v} of {a.latest}<button className="link" onClick={onLatest}>Show the latest</button></div>
}

// What the work on an artifact, or on one of its versions, cost (server/artifactcost.ts reads it
// from the transcripts), as the sidebar shows costs (Settings > Costs): dollars at API prices or at
// your effective rate, tokens, or a share of the weekly limit (for the 5-hour choice too: an
// artifact's work is usually older than 5 hours). The list shows the total; the version menu, each version's.
function costLabel(x: { usd: number; tokens: number }): string {
  if (state.money === 'tokens') return kTokens(x.tokens)
  return money(x.usd, state.money === 'pct' ? 'week' : state.money)
}

// Starred artifacts first; else the order stays (the newest change first).
export const byStar = (list: Artifact[]) => [...list].sort((x, y) => (y.starred ? 1 : 0) - (x.starred ? 1 : 0))

// Star an artifact, or take its star away. The server keeps it, so every device shows it.
// The page shows the change at once; the server's list then confirms it.
function star(a: Artifact, on: boolean) {
  state.artifacts = state.artifacts.map((x) => x.name === a.name ? { ...x, starred: on ? Date.now() : undefined } : x)
  changed()
  void api(`/api/artifacts/${encodeURIComponent(a.name)}/star`, 'POST', { on })
}
// Archive it, or take it out of the archive. The Artifacts page lists it only in archive mode
// (the sidebar's archive button, state.showArchived); it still opens from a link or a card.
function archive(a: Artifact, on: boolean) {
  state.artifacts = state.artifacts.map((x) => x.name === a.name ? { ...x, archived: on ? Date.now() : undefined } : x)
  changed()
  void api(`/api/artifacts/${encodeURIComponent(a.name)}/archive`, 'POST', { on })
}
function ArtifactArchive({ a }: { a: Artifact }) {
  return <button className="icon-btn archive-toggle" aria-label={a.archived ? 'Restore from the archive' : 'Archive'} onClick={(e) => { e.stopPropagation(); archive(a, !a.archived) }}>
    {a.archived ? <ArchiveRestoreIcon size={14} /> : <ArchiveBoxIcon size={14} />}
  </button>
}

// The same for an app (server/apps.ts: archiveApp). An archived app is closed.
function AppArchive({ s, a }: { s: SessionMeta; a: LocalApp }) {
  return <button className="icon-btn archive-toggle" data-pid="app-archive" aria-label={a.archived ? 'Restore from the archive' : 'Archive'} onClick={(e) => { e.stopPropagation(); void api(`/api/sessions/${s.id}/app/${a.id}`, 'POST', { archive: !a.archived }) }}>
    {a.archived ? <ArchiveRestoreIcon size={14} /> : <ArchiveBoxIcon size={14} />}
  </button>
}

function AppStar({ s, a }: { s: SessionMeta; a: LocalApp }) {
  return <button className={`icon-btn star-toggle${a.starred ? ' on' : ''}`} data-pid="app-star" aria-pressed={!!a.starred} aria-label={a.starred ? 'Remove the star' : 'Star'} onClick={(e) => { e.stopPropagation(); void api(`/api/sessions/${s.id}/app-star/${a.id}`, 'POST', { on: !a.starred }) }}><StarIcon size={14} /></button>
}

// Give it another title (server/artifacts.ts: renameArtifact writes it in artifact.json).
function rename(a: Artifact, title: string) {
  title = title.trim()
  if (!title || title === a.title) return
  state.artifacts = state.artifacts.map((x) => x.name === a.name ? { ...x, title } : x)
  changed()
  void api(`/api/artifacts/${encodeURIComponent(a.name)}/title`, 'POST', { title })
}
// The title in the head: a click on it opens a field to rename it (as a session's title does).
// Enter or a click away keeps the new title; Escape keeps the old one.
function ArtifactTitle({ a, editing, setEditing }: { a: Artifact; editing: boolean; setEditing(on: boolean): void }) {
  // What you typed; until then (null) the field shows the artifact's title.
  const [draft, setDraft] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  // Escape: the blur when the field goes away keeps the old title.
  const cancel = useRef(false)
  // The whole title is selected, so what you type replaces it: a frame later, after the click that
  // opened the field has ended (it puts the caret at the end).
  useEffect(() => {
    if (!editing) return
    setDraft(null)
    cancel.current = false
    field.current?.focus()
    const f = requestAnimationFrame(() => field.current?.select())
    return () => cancelAnimationFrame(f)
  }, [editing])
  if (!editing) return <span className="artifact-h2-text rename" onClick={() => setEditing(true)}>{a.title}</span>
  const save = () => { if (draft != null && !cancel.current) rename(a, draft); setEditing(false) }
  return <input ref={field} className="title-edit artifact-title-edit" aria-label="Title of the artifact" value={draft ?? a.title} maxLength={200} onChange={(e) => setDraft(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { cancel.current = true; setEditing(false) } }} />
}

// "Encrypted only" (server/e2etool.ts), for a page that may see the encryption settings.
function ArtifactLock({ a }: { a: Artifact }) {
  const st = useStore(), e = st.machines[machineOf(a.name)]?.e2e
  if (!e || (e.level === 'off' && !a.encryptedOnly)) return null
  const label = a.encryptedOnly ? 'Encrypted only: through the hub, only paired browsers see it. Click to remove this mark' : 'Mark it “encrypted only”: through the hub, only paired browsers then see it'
  return <button className={`icon-btn${a.encryptedOnly ? ' only-mark' : ''}`} data-pid="artifact-lock" aria-pressed={!!a.encryptedOnly} aria-label="Encrypted only" data-tip={label} onClick={(x) => { x.stopPropagation(); void api(`/api/artifacts/${encodeURIComponent(a.name)}/encrypted`, 'POST', { on: !a.encryptedOnly }) }}>{a.encryptedOnly ? <LockedIcon size={14} /> : <UnlockedIcon size={14} />}</button>
}

// tip: false in a list, where the pointer goes over it all the time.
export function ArtifactStar({ a, tip = true }: { a: Artifact; tip?: boolean }) {
  const label = a.starred ? 'Remove the star' : 'Star it: starred artifacts come first'
  return <button className={`icon-btn star-toggle${a.starred ? ' on' : ''}`} aria-pressed={!!a.starred} aria-label={label} data-tip={tip ? label : undefined} onClick={(e) => { e.stopPropagation(); star(a, !a.starred) }}><StarIcon size={14} /></button>
}

// The Preview tab of the panel beside a session (SidePanel.tsx): what its agent showed last, or
// an artifact it worked on. openChat: shows the conversation, when the panel takes its place.
export function ArtifactPane({ sid, openChat }: { sid: string; openChat(): void }) {
  const st = useStore()
  const mine = st.artifacts.filter((a) => a.edits.some((e) => e.sid === sid))
  const shown = st.preview[sid]
  const ownApp = appsFor(sid).find((x) => isMine(sid, x))
  const target: PreviewTarget | null = shown?.target ?? (mine[0] ? { artifact: mine[0].name } : ownApp ? { app: ownApp.a.id } : null)
  const a = target && 'artifact' in target ? artifactNamed(target.artifact, machineOf(sid)) : undefined
  const v = target && 'artifact' in target ? target.v : undefined
  const key = target ? ('url' in target ? target.url : 'app' in target ? `app:${target.app}` : `${target.artifact}@${v ?? ''}`) : ''
  const tab = target && ('url' in target ? target.url : 'app' in target ? appUrl(target.app) : windowUrl(a?.name ?? target.artifact, target.v))
  const frame = useRef<HTMLIFrameElement>(null)
  // Comment mode: a click in the page starts a comment (ArtifactNotes.tsx).
  const [commenting, setCommenting] = useState(false)
  usePageChat(a ? sid : null, frame, openChat)
  usePageRun(a && v == null ? a.name : null, sid, frame)
  // The picker: only the artifacts this session made or showed (and the one on view), starred first.
  // The Artifacts page lists the others.
  const choices = byStar([...new Set([...(a ? [a] : []), ...mine])])
  // Then the open apps. An app on view that closed stays in the list until you pick another thing.
  const appId = target && 'app' in target ? target.app : null
  const apps = appsFor(sid), closed = appId && !apps.some((x) => x.a.id === appId) ? appSession(appId) : undefined
  if (closed) apps.unshift({ s: closed, a: closed.apps!.find((x) => x.id === appId)! })
  const pick = (x: string) => showIn(sid, x.startsWith('app:') ? { app: x.slice(4) } : { artifact: x })
  return (
    <div className="artifact-pane">
      <div className="artifact-top">
        {target && 'url' in target
          ? <span className="artifact-url" title={target.url}>{target.url}</span>
          : <Picker label="Artifact" className="artifact-picker" value={appId ? `app:${appId}` : a?.name ?? ''} onPick={pick}
            choices={[
              ...choices.map((x, i) => ({ value: x.name, label: x.title, icon: <ArtifactIcon size={12} />, sub: timeAgo(x.mtime), star: !!x.starred, sep: i === choices.length - 1 })),
              ...apps.map(({ s, a: x }) => ({ value: `app:${x.id}`, label: x.name, icon: <AppIcon size={12} />, sub: [...appLine(s, x), s.id !== sid && s.title].filter(Boolean).join(' · ') })),
            ]} />}
        {a && <><ArtifactStar a={a} /><ArtifactLock a={a} /></>}
        <span className="grow" />
        {/* The title at the left; the view's buttons, then the version and Publish together, at the right. */}
        {a && <button className={`icon-btn${commenting ? ' on' : ''}`} aria-pressed={commenting} data-tip={commenting ? 'Stop commenting (tap Option)' : 'Comment on what you click (tap Option)'} onClick={() => setCommenting(!commenting)}><CommentIcon size={14} /></button>}
        {a && <>
          <VersionPicker a={a} v={v} onPick={(n) => showIn(sid, { artifact: a.name, v: n })} />
          <PublishControl a={a} v={v} />
        </>}
        {/* As on the Artifacts page: the artifact alone in this tab. A page of a dev server opens in a new tab. */}
        {tab && (a
          ? <a className="icon-btn artifact-alone" aria-label="Open the artifact alone" href={tab}><AloneIcon size={15} /></a>
          : <a className="icon-btn artifact-alone" aria-label="Open in a new tab" href={tab} target="_blank" rel="noreferrer"><OpenIcon size={14} /></a>)}
      </div>
      {a && v != null && <VersionBar a={a} v={v} onLatest={() => showIn(sid, { artifact: a.name })} />}
      {target
        ? <div className="artifact-body">
          <div className="artifact-stage">
            <ArtifactFrame key={key} target={a ? { artifact: a.name, v } : target} at={shown?.at ?? 0} frameRef={frame} />
            {/* Comments on what the page shows (ArtifactNotes.tsx). */}
            {a && <ArtifactNotes key={`notes:${key}`} sid={sid} artifact={a.name} v={v != null && v !== a.latest ? v : undefined} mtime={a.mtime} latest={a.latest} frame={frame} mode={commenting} setMode={setCommenting} />}
          </div>
        </div>
        : <div className="artifact-missing muted">Nothing to show yet.</div>}
    </div>
  )
}

// Whether a session has anything for its preview pane.
export const hasPreview = (sid: string) => !!state.preview[sid] || appsFor(sid).some((x) => isMine(sid, x)) || state.artifacts.some((a) => a.edits.some((e) => e.sid === sid))

// Show an artifact on the Artifacts page from elsewhere (the command palette): on a phone, the
// artifact itself, not the list.
let pickNext = false
export function openArtifact(name: string) {
  state.page = 'artifacts'; state.artifact = name; state.artifactV = undefined; state.sideOpen = false
  // An artifact of another workspace opens in its first one.
  const a = state.artifacts.find((x) => x.name === name)
  if (a && !artifactIn(a)) state.workspace = workspaceIn(a.workspaces?.[0], workspaces())
  pickNext = true
  changed()
}

// An app on the Artifacts page, in its session's workspace, with the list (archived or not) that has it.
export function openAppPage({ s, a }: AppEntry) {
  if (!!a.archived !== state.showArchived) showArchive(!!a.archived)
  if (!wsShown(wsOf(s))) state.workspace = wsOf(s)
  openArtifact(`app:${a.id}`)
}

// Esc closes what this is in, while it shows.
function OnEscape({ close }: { close(): void }) { useEscape(close); return null }

// The menu of an app: the session that opened it, and Restart and Stop while its program runs. The app
// stays in the list; when it does not run, its page has Start (RunningApp). With no start command, Stop
// takes a second click: only the session can start the app again.
function AppMenu({ s, a }: { s: SessionMeta; a: LocalApp }) {
  const [open, setOpen] = useState(false)
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setSure(false)
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    // A click in the app's own page (a frame) sends no event here; the window loses the focus.
    const away = () => setOpen(false)
    document.addEventListener('mousedown', down)
    window.addEventListener('blur', away)
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('blur', away) }
  }, [open])
  const pressed = useRef(false)
  const press = (e: React.PointerEvent) => {
    if (open) return
    pressMenu(e, { box: box.current, button: '.app-menu-btn', pressed, open: () => setOpen(true), close: () => setOpen(false) })
  }
  const send = async (what: 'stop' | 'restart') => { setOpen(false); setBusy(what); try { await api(`/api/sessions/${s.id}/app/${a.id}`, 'POST', { [what]: true }) } catch { /* shown */ } finally { setBusy('') } }
  const runs = !s.readOnly && a.state === 'open' && !a.off && !busy
  return <>
    {busy && <span className="muted small app-busy" role="status">{busy === 'restart' ? 'Restarting…' : 'Stopping…'}</span>}
    <div className="menu-wrap app-menu" ref={box}>
      <button className={`icon-btn app-menu-btn${open ? ' on' : ''}`} data-pid="app-menu" aria-label="More" aria-expanded={open} onPointerDown={press} onClick={() => { if (!pressedClick(pressed)) setOpen(!open) }}><MoreVIcon size={14} /></button>
      {open && <div className="menu"><OnEscape close={() => setOpen(false)} />
        <div className="menu-label">Opened by</div>
        <ToSession className="menu-icon-item" data-pid="app-session" id={s.id} go={() => { setOpen(false); select(s.id) }}><img src={critterUrl(s.look)} width={16} height={16} alt="" /><span className="app-menu-session">{s.title}</span></ToSession>
        {runs && <hr />}
        {runs && a.start && <button data-pid="app-restart" onClick={() => void send('restart')}>Restart</button>}
        {runs && <button className={sure ? 'danger' : ''} data-pid="app-stop" onClick={() => { if (a.start || sure) void send('stop'); else setSure(true) }}>{sure ? 'Stop it? It has no start command' : 'Stop'}</button>}
      </div>}
    </div>
  </>
}

// A section of the list on the Artifacts page: a click on its head closes it, and this browser keeps that.
// A closed one shows how many it has.
const closedKey = (id: string) => `codinger.artifactsClosed.${id}`
function useSection(id: string) {
  const [open, setOpen] = useState(() => localStorage.getItem(closedKey(id)) !== '1')
  return [open, () => { setOpen(!open); if (open) localStorage.setItem(closedKey(id), '1'); else localStorage.removeItem(closedKey(id)) }] as const
}
function SectionHead({ label, icon, n, open, toggle }: { label: string; icon: React.ReactNode; n: number; open: boolean; toggle(): void }) {
  return <h2 className="artifacts-section"><button className={open ? 'open' : ''} aria-expanded={open} data-pid="artifacts-section" onClick={toggle}><ChevronIcon size={11} /><span className="artifacts-section-icon">{icon}</span>{label}{!open && <span className="artifacts-section-n">{n}</span>}</button></h2>
}

// Every artifact: what it is, whether it is published, and a chat with the sessions that made it.
export function ArtifactsView() {
  const st = useStore()
  // The artifact and the version on view are in the page's address (url.ts).
  const v = st.artifactV
  const setV = (n?: number) => { state.artifactV = n; changed() }
  // Only the artifacts of the workspace on view.
  const inWs = artifactsShown(), more = artifactsHidden()
  // On the web each row names its machine, when there are artifacts of two or more (else FarMark).
  const many = st.web && new Set(inWs.map((x) => machineOf(x.name))).size > 1
  // In archive mode (the sidebar's archive button), only the archived ones, and only those that match
  // the sidebar's filter: by their title, or by the folders of the sessions that made them (an
  // artifact's own folder is in the artifacts folder, which no session has).
  const q = st.showArchived ? st.archiveQuery.trim().toLowerCase() : ''
  const places = (x: Artifact): Archived[] => {
    const ss = sessionsOf(x, st.sessions)
    return ss.length ? ss.map((s) => ({ cwd: s.cwd, machine: LOCAL, title: x.title })) : [{ cwd: '', machine: LOCAL, title: x.title }]
  }
  const pool = inWs.filter((x) => !!x.archived === st.showArchived)
  const match = archiveMatch(q, [...st.sessions.filter((s) => s.archived).map((s) => ({ cwd: s.cwd, machine: LOCAL, title: s.title })), ...pool.flatMap(places)])
  const shown = q ? pool.filter((x) => places(x).some(match)) : pool
  // The list: starred first; with the filter on Starred, only those.
  const [onlyStars, setOnlyStars] = useState(() => localStorage.getItem('codinger.artifactsFilter') === 'starred')
  const filter = (on: boolean) => { setOnlyStars(on); localStorage.setItem('codinger.artifactsFilter', on ? 'starred' : 'all') }
  const starOnly = onlyStars && !st.showArchived
  const list = starOnly ? shown.filter((x) => x.starred) : byStar(shown)
  // An archived artifact still shows when you open it (a link, a card); with none chosen, the page shows only the list.
  const picks = artifactNamed(st.artifact)
  // The open apps have a section of their own above the artifacts. One on view is "app:<id>" in state.artifact.
  const everyApp = appEntries(), apps = everyApp.filter((x) => !!x.a.archived === st.showArchived), app = appOnView(everyApp, st.artifact)
  useAppsOff(apps)
  // Starred first, or only those, as the artifacts. In archive mode, the archived ones, by the same filter.
  const appRows = starOnly ? apps.filter((x) => x.a.starred) : q ? apps.filter(({ s, a: x }) => archiveMatch(q, [{ cwd: s.cwd, machine: LOCAL, title: x.name }])({ cwd: s.cwd, machine: LOCAL, title: x.name })) : [...apps].sort((x, y) => (y.a.starred ? 1 : 0) - (x.a.starred ? 1 : 0))
  const [appsOpen, toggleApps] = useSection('apps'), [artsOpen, toggleArts] = useSection('artifacts')
  // With no apps there are no section heads, so the artifacts always show.
  const listOpen = artsOpen || !appRows.length
  const a = app ? undefined : picks && artifactIn(picks) ? picks : undefined
  // On a phone the list and the artifact take turns: a tap shows the artifact, Back the list.
  // There the version and Publish wait behind a menu button.
  const [picked, setPicked] = useState(false)
  useEffect(() => { if (pickNext) { pickNext = false; setPicked(true) } })
  const [tools, setTools] = useState(false)
  // Comment mode, from the Comment button in the head: it opens the chat, whose session gets the comments.
  const [commenting, setCommenting] = useState(false)
  const comment = () => { if (!commenting) setChatOpen(true); setCommenting(!commenting) }
  const choose = (name: string) => { state.artifact = name; state.artifactV = undefined; setPicked(true); setTools(false); changed() }
  // As the preview pane has: a new tab, and the full width (no list). Not kept: each time you
  // come to the Artifacts page, the list shows.
  const [full, setFull] = useState(false)
  // The description and the folder: under the head, after a click on the info button.
  const [info, setInfo] = useState(false)
  const tab = a && windowUrl(a.name, v)
  // The machine whose Prolifica account the list names: this page's own, or on the web the first one.
  const own = machineList()[0]
  // The list's width: drag its border.
  const [listW, setListW] = useWidth('artifactsList', 300)
  // The title in the head is a field (a click on it, or Rename in the menu of a row).
  const [naming, setNaming] = useState<string | null>(null)
  // A right click on an artifact (a long press on a phone): rename it, archive it, or move it to another workspace (ArtifactMove.tsx).
  const mover = useArtifactMove((x): MenuItem[] => [
    { label: 'Rename', icon: <PencilIcon size={14} />, run: () => { choose(x.name); setNaming(x.name) } },
    x.archived ? { label: 'Restore', icon: <ArchiveRestoreIcon size={14} />, run: () => archive(x, false) } : { label: 'Archive', icon: <ArchiveBoxIcon size={14} />, run: () => archive(x, true) },
  ])
  return (
    <div className={`artifacts-view${picked ? ' picked' : ''}${full ? ' full' : ''}`}>
      <div className="artifacts-list" style={{ width: listW }}>
        <div className="artifacts-head">
          <h1>Artifacts</h1>
          {/* Hides the list (the strip in its place shows it again). On a phone the list is the whole page: back to the session. */}
          <button className="icon-btn" aria-label="Hide the list" onClick={() => { if (matchMedia('(max-width: 720px)').matches) { state.page = null; changed() } else setFull(true) }}><HideLeftIcon size={15} /></button>
        </div>
        {own?.prolifica && (
          <div className="artifacts-conn muted small">
            Prolifica: {own.prolifica.handle ? `@${own.prolifica.handle}` : 'connected'}
            <button className="link" onClick={() => void api('/api/prolifica', 'DELETE', undefined, own!.name)}>Disconnect</button>
          </div>
        )}
        {/* Archived is archive mode, the same state as the sidebar's archive button: a click on one changes both. */}
        <div className="artifacts-filter" role="group" aria-label="Show">
          <button className={!st.showArchived && !onlyStars ? 'on' : ''} aria-pressed={!st.showArchived && !onlyStars} onClick={() => { filter(false); if (st.showArchived) showArchive(false) }}>All</button>
          <button className={starOnly ? 'on' : ''} aria-pressed={starOnly} onClick={() => { filter(true); if (st.showArchived) showArchive(false) }}><StarIcon size={11} /> Starred</button>
          <button className={st.showArchived ? 'on' : ''} aria-pressed={st.showArchived} data-pid="artifacts-archived" onClick={() => { if (!st.showArchived) showArchive(true) }}><ArchiveBoxIcon size={11} /> Archived</button>
        </div>
        {appRows.length > 0 && <>
          <SectionHead label="Apps" icon={<AppIcon size={13} />} n={appRows.length} open={appsOpen} toggle={toggleApps} />
          {appsOpen && appRows.map(({ s, a: x }) => (
            <div key={x.id} className={`artifact-row${x === app?.a ? ' active' : ''}${x.state === 'open' && !x.off ? '' : ' app-off'}${x.starred ? ' starred' : ''}`} data-pid="app-row">
              <a className="artifact-row-main" href={appUrl(x.id)} draggable={false} onClick={(e) => { if (browsersClick(e)) return; e.preventDefault(); choose(`app:${x.id}`) }}>
                <span className="artifact-title">{x.name}<FarMark id={s.id} /></span>
                <span className="muted small artifact-row-sub">{[...appLine(s, x).slice(st.web ? 0 : 1), s.title].filter(Boolean).join(' · ')}</span>
              </a>
              {!s.readOnly && <span className="artifact-row-tools"><AppStar s={s} a={x} /><AppArchive s={s} a={x} /></span>}
            </div>
          ))}
          <SectionHead label="Artifacts" icon={<ArtifactIcon size={13} />} n={list.length} open={artsOpen} toggle={toggleArts} />
        </>}
        {listOpen && !list.length && <div className="muted artifacts-empty">{st.showArchived
          ? q && pool.length ? `No archived artifact matches “${st.archiveQuery.trim()}”.` : 'No archived artifacts in this workspace.'
          : starOnly && shown.length ? 'No starred artifacts in this workspace. A click on the star of an artifact puts it here.'
          : <>{st.artifacts.length ? 'No artifacts in this workspace yet.' : 'No artifacts yet.'} Ask an agent to make one, for example a chart of some data.</>}</div>}
        {listOpen && more > 0 && !st.showArchived && (
          <div className="artifacts-conn muted small">{more} more on your other machines <button className="link" onClick={() => setRemoteOn(true)}>Show</button></div>
        )}
        {listOpen && list.map((x) => {
          const sids = new Set(x.edits.map((e) => e.sid))
          const Vis = x.published && VIS_ICON[x.published.visibility]
          return (
            <div key={x.name} className={`artifact-row${x === a ? ' active' : ''}${x.starred ? ' starred' : ''}`} {...mover.rowProps(x)}>
              <a className="artifact-row-main" href={windowUrl(x.name)} draggable={false} onClick={(e) => { if (browsersClick(e)) return; e.preventDefault(); choose(x.name) }}>
                <span className="artifact-title">{x.title}{x.latest != null && <span className="artifact-vpill">v{x.latest}</span>}<FarMark id={x.name} />{x.protected && <span className="artifact-protected" aria-label="Protected"><ShieldIcon size={12} /></span>}</span>
                {/* Not published is the usual case, so it says nothing; published: who can see it, and its version on Prolifica. */}
                <span className="muted small artifact-row-sub">
                  {many && `${labelOf(machineOf(x.name))} · `}{timeAgo(x.mtime)}{sids.size > 0 && ` · ${sids.size} ${sids.size === 1 ? 'session' : 'sessions'}`}
                  {Vis && <> · <span className="artifact-row-pub" aria-label={`Published, ${x.published!.visibility}, version ${x.published!.version}`}><Vis size={11} />v{x.published!.version}</span></>}
                  {x.cost && ` · ${costLabel(x.cost)}`}
                </span>
                {x.error && <span className="small err">{x.error}</span>}
              </a>
              <span className="artifact-row-tools">
                <ArtifactStar a={x} tip={false} />
                <ArtifactArchive a={x} />
              </span>
            </div>
          )
        })}
      </div>
      {mover.ui}
      {/* A click on the splitter hides the list, as on the sidebar's; the strip in its place shows it again. */}
      {full ? <Reveal side="left" label="Show the list" pid="artifacts-list-reveal" onClick={() => setFull(false)} />
        : <Splitter width={listW} setWidth={setListW} min={200} max={640} initial={300} tip="Drag to resize · click to hide" onClick={() => setFull(true)} />}
      {!app && !a && <div className="artifact-detail artifact-none muted">{appRows.length || list.length ? `Choose ${appRows.length ? 'an app or ' : ''}an artifact.` : ''}</div>}
      {app && (
        <div className="artifact-detail">
          <div className="artifact-detail-head">
            <button className="icon-btn artifact-back" aria-label="Back to the list" onClick={() => setPicked(false)}><BackIcon size={16} /></button>
            <div className="grow"><h2><span className="artifact-h2-text">{app.a.name}</span>{!app.s.readOnly && <><AppStar s={app.s} a={app.a} /><AppArchive s={app.s} a={app.a} /></>}</h2></div>
            <AppMenu key={app.a.id} s={app.s} a={app.a} />
            <a className="icon-btn app-open" aria-label="Open in a new tab" href={appUrl(app.a.id)} target="_blank" rel="noreferrer"><OpenIcon size={14} /></a>
          </div>
          <AppBody s={app.s} id={app.a.id} onOpen={(n, ver) => { state.artifact = n; state.artifactV = ver; changed() }} />
        </div>
      )}
      {a && (
        <div className={`artifact-detail${tools ? ' more-open' : ''}`}>
          <div className="artifact-detail-head">
            <button className="icon-btn artifact-back" aria-label="Back to the list" onClick={() => setPicked(false)}><BackIcon size={16} /></button>
            <div className="grow">
              <h2>
                <ArtifactTitle a={a} editing={naming === a.name} setEditing={(on) => setNaming(on ? a.name : null)} /><ArtifactStar a={a} /><ArtifactLock a={a} /><ArtifactArchive a={a} />
                <button className={`icon-btn artifact-info-btn${info ? ' on' : ''}`} aria-expanded={info} aria-label="About this artifact" onClick={() => setInfo(!info)}><InfoIcon size={14} /></button>
              </h2>
            </div>
            {!st.share && <button className={`icon-btn artifact-comment${commenting ? ' on' : ''}`} aria-pressed={commenting} data-tip={commenting ? 'Stop commenting (tap Option)' : 'Comment on what you click in the page (tap Option)'} aria-label="Comment on the page" onClick={comment}><CommentIcon size={16} /></button>}
            <button className="icon-btn artifact-more" aria-label="Version and publishing" aria-expanded={tools} onClick={() => setTools(!tools)}><MoreIcon size={18} /></button>
            <h2 className="artifact-more-title">{a.title}</h2>
            {a.description && <p className="muted artifact-more-desc">{a.description}</p>}
            <span className="artifact-detail-actions">
              <VersionPicker a={a} v={v} onPick={setV} />
              <PublishControl key={a.name} a={a} v={v} />
              {/* The page with only the artifact and its chat, in this tab; Cmd+click opens a new tab, as on any link. */}
              {tab && <a className="icon-btn artifact-alone" aria-label="Open the artifact alone" href={tab}><AloneIcon size={15} /></a>}
            </span>
          </div>
          {info && (
            <div className="artifact-info">
              {a.description && <p>{a.description}</p>}
              {folderOf(a) && <code className="small">{folderOf(a)}</code>}
            </div>
          )}
          {v != null && <VersionBar a={a} v={v} onLatest={() => setV(undefined)} />}
          <ChatBody a={a} name={a.name} v={v} comment={[commenting, setCommenting]} onV={setV}
            onOpen={(n, ver) => { state.artifact = n; state.artifactV = ver; changed() }} />
        </div>
      )}
    </div>
  )
}

// The page "Open in a new tab" opens (url.ts: artifactWindow): the artifact across the whole
// window, on Codinger's origin, so its chat can show beside it.
// The version menu is in the head of its chat; the address keeps the version that shows.
export function ArtifactWindow({ name, v: first }: { name: string; v?: number }) {
  const st = useStore()
  const a = artifactNamed(name)
  const [v, setVersion] = useState(first)
  const setV = (n?: number) => { setVersion(n); history.replaceState(history.state, '', windowUrl(a?.name ?? name, n)) }
  // Opened on the latest version, the window follows the latest: a new version shows when it comes.
  useEffect(() => { if (a && v != null && v === a.latest) setV(undefined) }, [!!a])
  useEffect(() => { document.title = a ? (v != null && v !== a.latest ? `${a.title} · v${v}` : a.title) : localId(name) }, [a?.title, v])
  return (
    <div className="artifact-window">
      {a && v != null && <VersionBar a={a} v={v} onLatest={() => setV(undefined)} />}
      <ChatBody a={a} name={a?.name ?? name} v={v} onV={setV} versions={a && <VersionPicker a={a} v={v} onPick={setV} />}
        onOpen={(n, ver) => location.assign(windowUrl(n, ver))} />
    </div>
  )
}

// An app and its chat (the Artifacts page, and the tab with only the app). The chat starts on the session that opened the app.
// onOpen: shows an artifact (a click on it in the chat).
function AppBody({ s, id, onOpen }: { s: SessionMeta; id: string; onOpen(name: string, v?: number): void }) {
  const st = useStore()
  const a = s.apps?.find((x) => x.id === id)
  const [sid, pick] = useAppChatSession(s, a)
  const chat = !!a && chatOpen() && !st.share
  // Set as it renders, so the chat's cards say so at once (as in ChatBody).
  const openHere = (n: string, ver?: number) => onOpen(n, ver !== artifactNamed(n)?.latest ? ver : undefined)
  if (chat && sid) hosts.set(sid, openHere)
  useEffect(() => { if (!chat || !sid) return; hosts.set(sid, openHere); return () => { hosts.delete(sid) } })
  return (
    <div className={`artifact-body${chat && chatLeft() ? ' chat-left' : ''}`}>
      <div className="artifact-stage">
        <AppFrame key={id} id={id} />
        {!chat && !st.share && <ChatButton what="app" onClick={() => setChatOpen(true)} />}
      </div>
      {chat && <Suspense fallback={null}><AppChat s={s} a={a} sid={sid} pick={pick} onClose={() => setChatOpen(false)} /></Suspense>}
    </div>
  )
}

// The page and its chat (the Artifacts page, and the tab with only the artifact). The session
// preview pane has no chat: the session beside it is the chat. While the chat shows a session,
// comments on the page go to that session, as in the preview pane (ArtifactNotes.tsx); before
// it has one, they wait for the first message (newChatKey).
// comment: comment mode, when the page around keeps it and has its own Comment button (the
// Artifacts page); else the button is in the chat's head.
// onV: shows another version. When the chat's session makes a new version while an old one shows,
// the new one shows; a new version from another session shows only the bar (VersionBar).
// versions: the version menu, in the chat's head (the tab with only the artifact).
// onOpen: shows another artifact (a click on it in the chat); this one, it shows with onV.
function ChatBody({ a, name, v, comment, onV, versions, onOpen }: { a?: Artifact; name: string; v?: number; comment?: [boolean, (on: boolean) => void]; onV?(v?: number): void; versions?: React.ReactNode; onOpen?(name: string, v?: number): void }) {
  const st = useStore()
  const chat = !!a && chatOpen() && !st.share
  const [sid, pick] = useChatSession(name)
  const m = sid ? st.sessions.find((s) => s.id === sid) : undefined
  const frame = useRef<HTMLIFrameElement>(null)
  const chatSid = m ? m.id : newChatKey(name)
  usePageChat(a && !st.share ? chatSid : null, frame, () => { if (!chatOpen()) setChatOpen(true) })
  usePageRun(a && !st.share && v == null ? name : null, m?.id ?? null, frame)
  const own = useState(false)
  const [commenting, setCommenting] = comment ?? own
  const notesSid = chat ? chatSid : undefined
  // With the chat closed, comments stop.
  useEffect(() => { if (!chat) setCommenting(false) }, [chat])
  const key = `${name}@${v ?? ''}`
  // A click on an artifact in the chat shows it here, at the version clicked (the latest: the page as it is now).
  // Set as it renders, so the chat's cards say so at once.
  const host = m && chat && (onV || onOpen) ? m.id : undefined
  const openHere = (n: string, ver?: number) => {
    const art = st.artifacts.find((x) => x.name === n)
    const at = ver != null && ver !== art?.latest ? ver : undefined
    if (n === name) onV?.(at); else onOpen?.(n, at)
  }
  if (host) hosts.set(host, openHere)
  useEffect(() => { if (!host) return; hosts.set(host, openHere); return () => { hosts.delete(host) } })
  const last = useRef(a?.latest)
  useEffect(() => {
    const was = last.current
    last.current = a?.latest
    if (!a || !onV || !m || v == null || was == null || a.latest == null || a.latest <= was) return
    const by = [...a.edits].reverse().find((e) => e.v === a.latest)
    if (by && by.sid === m.id) onV(undefined)
  }, [a?.latest])
  return (
    // Where the chat covers the page (a phone), comment mode hides the chat, and the chat button
    // shows it again and stops comment mode (styles.css).
    <div className={`artifact-body${chat && chatLeft() ? ' chat-left' : ''}${chat && commenting ? ' commenting' : ''}`}>
      <div className="artifact-stage">
        <ArtifactFrame key={key} target={{ artifact: name, v }} frameRef={frame} />
        {a && notesSid && <ArtifactNotes key={`notes:${key}:${notesSid}`} sid={notesSid} artifact={a.name} v={v != null && v !== a.latest ? v : undefined} mtime={a.mtime} latest={a.latest} frame={frame} mode={commenting} setMode={setCommenting} />}
        {a && !chat && !st.share && <ChatButton onClick={() => setChatOpen(true)} />}
        {chat && commenting && <ChatButton className="back-to-chat" onClick={() => setCommenting(false)} />}
      </div>
      {chat && <Suspense fallback={null}><ArtifactChat a={a} v={v} sid={sid} pick={pick} commenting={commenting} setCommenting={setCommenting} commentButton={!comment} versions={versions} onClose={() => setChatOpen(false)} /></Suspense>}
    </div>
  )
}
