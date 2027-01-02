import { LockedNote, OnlyMark } from './Encryption.tsx'
import { playGesture } from '../sounds.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogos.tsx'
import { chromeName, effortLabel, effortsFor, LIVE_EFFORT, PROVIDER_NAMES, providerOf } from '../../../shared/providers.ts'
import { useProviders } from '../providers.ts'
import type { BgTask, Mail, PermissionMode, SessionMeta, SlashCommand } from '../../../shared/types.ts'
import { MAX_RUN } from '../../../shared/mail.ts'
import { sendItems } from './Workspaces.tsx'
import { agentCallOf, api, changed, closeSession, composerKey, composerOf, draftsOf, hasContent, isCommand as isSlash, loadEvents, select, sendCount, sendQueued, setComposer, state, undismissItem, useKey, useStore, deselect, idFrom, machineOf, labelOf, localId, panelOf, panelLeft, setPanel, revealTool, type PanelTab } from '../store.ts'
import { newTab, sessionUrl } from '../url.ts'
import { ToSession } from './ToSession.tsx'
import { fatigue, kTokens } from '../util.ts'
import { Mascot, STATUS_LABEL } from './Mascot.tsx'
import { dragToGroup, RemoteMark } from './Sidebar.tsx'
import { commentSends, RichInput } from './Inputs.tsx'
import { Transcript } from './Transcript.tsx'
import { ItemCount } from './AttentionPanel.tsx'
import { hasPreview, useEditedApps } from './Artifacts.tsx'
import { SidePanel } from './SidePanel.tsx'
import { revealItem, useItems } from '../items.ts'
import { confirmDialog } from './ConfirmDialog.tsx'
import { ArchiveBoxIcon, ArchiveRestoreIcon, BotIcon, BrainIcon, CheckIcon, ChevronIcon, ChildrenIcon, ClipIcon, FolderIcon, AutopilotIcon, ChromeIcon, FreshIcon, ModeIcon, NotesIcon, PlugIcon, ShareIcon, TrashIcon, WorkspaceIcon, MailIcon, MoreVIcon, PanelIcon, SendIcon, StarIcon, StopIcon, TerminalIcon, TimerIcon, UndoIcon, XIcon } from './Icons.tsx'
import { hasChrome } from '../../../shared/flags.ts'
import { renderInline } from '../util.ts'
import { isReaction } from '../emoji.ts'
import { Reveal, Splitter, useWidth } from './Splitter.tsx'
import { cacheOf, isShare, limitLeft, minutes, moneyLong, ofFresh, pct, shareOf, spendOf, spendOfAll, toggleMoney, useNow, usd } from '../cache.ts'
import { ttlLabel } from '../../../shared/cache.ts'
import { effectiveRate, useCosts } from './CostPanel.tsx'
import { NotesDialog, notesItem } from './NotesDialog.tsx'
import { FreshDialog, FreshOffer, openFresh } from './Fresh.tsx'
import { StateMark, TasksDialog } from './TasksDialog.tsx'
import { McpDialog } from './McpDialog.tsx'
import { shortPath } from './DirPicker.tsx'
import { Select } from './Select.tsx'
import { AutopilotPanel, autopilotOn, budgetLabel } from './Autopilot.tsx'
import { PublishDialog } from './PublishDialog.tsx'
import { pressMenu, pressedClick } from '../pressMenu.ts'

// How full the context is: a bar with a number after it. A click shows the next number: the tokens
// in context, what the session cost (at API prices, and to you at your effective rate of the last
// 7 days), or the percent of the context. No tooltip, as in the head of an artifact's chat
// (ArtifactChat.tsx: ChatContext). The choice is kept for the session heads.
type CtxShow = 'tokens' | 'usd' | 'pct'
const CTX_NEXT: Record<CtxShow, CtxShow> = { tokens: 'usd', usd: 'pct', pct: 'tokens' }
const CTX_KEY = 'codinger.headContextShows'
export function HeadContext({ m }: { m: SessionMeta }) {
  const [show, setShow] = useState<CtxShow>(() => { const v = localStorage.getItem(CTX_KEY); return v === 'usd' || v === 'pct' ? v : 'tokens' })
  const next = () => { const v = CTX_NEXT[show]; localStorage.setItem(CTX_KEY, v); setShow(v) }
  // The effective rate is for a Claude plan: another agent's plan has no price here.
  const rate = effectiveRate(useCosts())
  const used = m.context.used
  const window = Math.max(m.context.window, used)
  const pct = Math.min(100, (used / (window || 1)) * 100)
  const f = fatigue(used, window)
  const color = f < 0.35 ? 'var(--ok)' : f < 0.6 ? 'var(--warn)' : f < 0.85 ? 'var(--hot)' : 'var(--bad)'
  const cost = m.spend?.usd ?? 0
  const yours = rate != null && !m.provider ? cost * rate : null
  const text = show === 'tokens' ? `${kTokens(used)} / ${kTokens(window)}` : show === 'usd' ? (yours != null ? `${usd(cost)} · ${usd(yours)}` : usd(cost)) : `${Math.round(pct)}%`
  return (
    <button className="head-ctx" data-pid="head-context" onClick={next}>
      <span className="gauge-bar"><span style={{ width: `${Math.max(pct, used ? 1 : 0)}%`, background: color }} /></span>
      <span>{text}</span>
    </button>
  )
}

// How long the prompt cache keeps this conversation; past that, the next send pays to write it again.
// The tooltip answers "chat on here, or start a new session from the notes?" with the numbers.
// A tiny pill: a timer icon, and the minutes left while the cache is warm and the agent is quiet.
// The prices are only in its tooltip.
export function CachePill({ m }: { m: SessionMeta }) {
  const now = useNow()
  useStore()   // the dollars-or-percent choice
  const c = cacheOf(m, now)
  if (c.left == null) return null
  const busy = m.status === 'working' || m.status === 'permission'
  const soon = !c.cold && c.left < (c.ttl >= 3_600_000 ? 10 : 2) * 60_000
  const { cold: costCold, warm: costWarm } = c.limit
  const cost = (d: number, share: number | null) => `${usd(d)} (${ofFresh(d, c.dollars.fresh)} of those tokens${share != null ? `, about ${pct(share)} of your 5-hour limit` : ''})`
  const tokens = kTokens(m.context.used)
  const here = c.cold
    ? `The prompt cache expired ${minutes(-c.left)} ago. A message here re-caches all ${tokens} tokens: ${cost(c.dollars.cold, costCold)}. With a warm cache, a message cost ${usd(c.dollars.warm)}.`
    : `The prompt cache stays warm ${minutes(c.left)} more (${ttlLabel(c.ttl)} after each call). A message here reads ${tokens} cached tokens: ${cost(c.dollars.warm, costWarm)}.`
  const f = c.fresh
  const fresh = `A new session from the notes: about ${usd(f.first)} for the first message, then about ${usd(f.next)} a message (it starts at about ${kTokens(f.tokens)} tokens).`
    + (f.after == null ? ' It does not cost less.' : f.after <= 1 ? ' It costs less from the first message.' : ` It costs less after about ${f.after} messages.`)
  const title = `${here}\n\n${fresh} Neither counts what each reply adds.${costWarm == null ? '\n\nCodinger does not know the 5-hour limit in dollars yet.' : ''}`
  return (
    <span className={`cache-pill cache-timer${c.cold ? ' cold' : soon ? ' soon' : ' warm'}${c.blocked ? ' blocked' : ''}${busy || c.cold ? ' bare' : ''}`} aria-label="Prompt cache" data-tip={title}>
      <TimerIcon size={12} />
      {!busy && !c.cold && <span>{minutes(c.left)}</span>}
    </span>
  )
}

const MODES: { v: PermissionMode; label: string }[] = [
  { v: 'auto', label: 'Auto mode' },
  { v: 'default', label: 'Ask before tools' },
  { v: 'acceptEdits', label: 'Auto-accept edits' },
  { v: 'plan', label: 'Plan only' },
  { v: 'bypassPermissions', label: 'Bypass permissions' },
]

// The session's names: in Claude Code it is "codinger-<id>". A click copies that name.
// Its id as @7ef1aff9, the address that send_message and read_session take; a click copies it so,
// and agents know the form from their instructions (server/prompts.ts). The marks keep the @ in
// front: .head-sub .mono runs right to left, so a long one is cut at its start.
function IdChip({ m }: { m: SessionMeta }) {
  const [copied, setCopied] = useState(false)
  const id = `@${localId(m.id)}`
  const copy = () => { void navigator.clipboard.writeText(id); setCopied(true); setTimeout(() => setCopied(false), 1200) }
  return <button className="link mono head-id" title={`Codinger session ${id}\n${m.provider ? PROVIDER_NAMES[m.provider].cli : `Claude Code: name codinger-${localId(m.id)},`} session ${m.claudeSessionId}\nClick to copy ${id}`} onClick={copy}>{copied ? 'copied' : <>{'\u200E'}<span className="head-at">@</span>{localId(m.id) + '\u200E'}</>}</button>
}

// How hard it thinks, after its id. A menu where the agent takes a new level mid-chat (Codex,
// Antigravity: the next turn uses it); elsewhere the level it started with.
function EffortChip({ m }: { m: SessionMeta }) {
  const id = providerOf(m)
  const info = useProviders(machineOf(m.id))?.find((p) => p.id === id)
  const { levels, fallback } = effortsFor(info, m.model ?? m.expectedModel)
  if (!levels.length && !m.effort) return null
  const label = m.effort ? effortLabel(m.effort) : fallback ? effortLabel(fallback) : 'Default'
  const live = LIVE_EFFORT.includes(id) && levels.length > 0 && m.kind === 'worker'
  if (!live) return <span className="muted head-effort" data-tip={`Thinking: ${label}. ${PROVIDER_NAMES[id].cli} takes it only when the session starts.`}><BrainIcon size={13} />{label}</span>
  return (
    <Select className="muted head-effort live" pid="head-effort" label="Thinking" value={m.effort ?? ''} onChange={(v) => void api(`/api/sessions/${m.id}`, 'PATCH', { effort: v })}
      options={[...(m.effort ? [] : [{ value: '', label: `${label} (default)` }]), ...levels.map((l) => ({ value: l, label: effortLabel(l) }))]}>
      <BrainIcon size={13} />{label}
    </Select>
  )
}

export function SessionHeader({ m, extra, end }: { m: SessionMeta; extra?: React.ReactNode; end?: React.ReactNode }) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(m.title)
  useEffect(() => setTitle(m.title), [m.title])
  const save = () => { setEditing(false); if (title.trim() && title !== m.title) void api(`/api/sessions/${m.id}`, 'PATCH', { title }) }
  // An alias or the default shows what it ran last time until Claude Code reports.
  const model = m.model?.includes('-') ? m.model : m.expectedModel ?? m.model
  const parent = useStore().sessions.find((x) => x.id === m.parentId)
  // In a narrow head the head is one line; this button shows the gauges and the mode (styles.css).
  const [more, setMore] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [menu, setMenu] = useState<Menu>(null)
  const [fresh, setFresh] = useState(false)
  const ap = m.autopilot
  // Under 680px (and always on a phone) the head takes the phone's one-line layout.
  const head = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  // Notes and MCP servers: rarely used, so they are in the menu and open their dialogs from there.
  const [dialog, setDialog] = useState<null | 'notes' | 'mcp'>(null)
  const worker = m.kind === 'worker'
  // /freshen in the message box, the offer above it and the Notes dialog open the dialog here.
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ sid: string }>).detail.sid === m.id) setFresh(true) }
    window.addEventListener('codinger:fresh', on)
    return () => window.removeEventListener('codinger:fresh', on)
  }, [m.id])
  useEffect(() => {
    const el = head.current, phone = matchMedia('(max-width: 720px)')
    if (!el) return
    const check = () => setNarrow(phone.matches || el.clientWidth < 680)
    const ro = new ResizeObserver(check)
    ro.observe(el)
    phone.addEventListener('change', check)
    return () => { ro.disconnect(); phone.removeEventListener('change', check) }
  }, [])
  return (
    <header ref={head} className={`session-head${narrow ? ' narrow' : ''}${more ? ' head-open' : ''}`}>
      {/* Drag it onto a group in the sidebar to move the session there. */}
      <span className="head-critter" onPointerDown={(e) => dragToGroup(e, m)}>
        <Mascot status={m.status} look={m.look} fatigue={fatigue(m.context.used, m.context.window)} size={45} title={STATUS_LABEL[m.status]} child={!!m.parentId} review={!!m.pendingReviews} starred={m.starred} />
        <RemoteMark s={m} size={14} />
      </span>
      <div className="head-main">
        {/* The star and the archive button come right after the title, as in the head of an artifact. */}
        <div className="head-title">
          {editing
            ? <input className="title-edit" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setTitle(m.title); setEditing(false) } }} />
            : <h1 className="rename" onClick={() => setEditing(true)}>{m.title}</h1>}
          {!editing && worker && <>
            <button className={`icon-btn star-toggle${m.starred ? ' on' : ''}`} aria-pressed={!!m.starred} aria-label={m.starred ? 'Remove the star' : 'Star'} data-tip={m.starred ? 'Remove the star' : 'Star this session: it goes to the top of its group'} onClick={() => void api(`/api/sessions/${m.id}`, 'PATCH', { starred: !m.starred })}><StarIcon size={14} /></button>
            {m.encryptedOnly && <OnlyMark />}
            {/* Archived, the icon has the accent colour. You stay in the chat, from here and from Close. */}
            <button className={`icon-btn archive-toggle${m.archived ? ' on' : ''}`} aria-pressed={!!m.archived} aria-label={m.archived ? 'Restore from the archive' : 'Archive'} onClick={() => void api(`/api/sessions/${m.id}`, 'PATCH', { archived: !m.archived })}>
              {m.archived ? <ArchiveRestoreIcon size={14} /> : <ArchiveBoxIcon size={14} />}
            </button>
          </>}
        </div>
        {/* Claude renamed a session you had named: your name stays one click away.
            While you edit the title it is hidden but keeps its space, so nothing moves. */}
        {m.titleBefore != null && (
          <span className="title-before muted" style={editing ? { visibility: 'hidden' } : undefined}>was “{m.titleBefore}” <button className="link" onClick={() => void api(`/api/sessions/${m.id}`, 'PATCH', { title: m.titleBefore, undo: true })}>Undo</button></span>
        )}
        <div className="head-sub">
          {/* The critter shows the status; only compacting and a fresh start, which it does not show, have a tag. */}
          {m.compacting && <span className={`status-pill st-${m.status}`}>compacting</span>}
          {m.startingFresh && <span className={`status-pill st-${m.status}`}>starting fresh</span>}
          <span className="muted mono path" title={m.cwd}>{'\u200E' + shortPath(m.cwd) + '\u200E'}</span>
          <span className="muted head-agent" data-tip={`${PROVIDER_NAMES[providerOf(m)].name}, through ${PROVIDER_NAMES[providerOf(m)].cli}`}><AgentLogo id={providerOf(m)} size={13} /></span>
          {model && <span className="muted head-model" title={m.model?.includes('-') ? undefined : 'Model used for this choice last time'}>{model}</span>}
          <EffortChip m={m} />
          {/* The user's Chrome (--chrome, or turned on later): the agent has the browser tools and works in your Chrome. */}
          {(m.chrome || hasChrome(m.flags)) && <span className="muted head-browser" data-pid="head-browser" data-tip={`${chromeName(providerOf(m))} is on: the agent can use your Chrome, with your sign-ins`}><ChromeIcon size={13} />Chrome</span>}
          <IdChip m={m} />
          {parent && <ToSession className="link head-parent" title="Show the session that started this one" id={parent.id}>from {parent.title}</ToSession>}
          {/* Its transcript is public: say so, one click from its link. */}
          {m.share && <button className="link head-published" onClick={() => setPublishing(true)}>published</button>}
        </div>
      </div>
      <div className="head-side">
        <div className="head-gauges">
          {/* The prompt cache is Claude Code's; other agents have none here yet. */}
          {!m.provider && <CachePill m={m} />}
          <HeadContext m={m} />
        </div>
        <div className="head-actions">
          <span className="head-mode">
            {/* While autopilot runs, the head says so; a click opens it in the menu. */}
            {m.kind === 'worker' && autopilotOn(m) && <button className="autopilot-on" onClick={() => setMenu('autopilot')}>Autopilot · {budgetLabel(ap!.unit, Math.max(0, ap!.budget - ap!.used))} left</button>}
            <ChildrenButton m={m} />
          </span>
          {extra}
          <button className="icon-tall head-more" aria-label={more ? 'Fewer details' : 'More details'} onClick={() => setMore(!more)}><ChevronIcon size={15} /></button>
          <SessionMenu m={m} open={menu} setOpen={setMenu} onPublish={() => setPublishing(true)} onDialog={(d) => d === 'fresh' ? setFresh(true) : setDialog(d)} />
          {end}
        </div>
      </div>
      {publishing && <PublishDialog m={m} onClose={() => setPublishing(false)} />}
      {fresh && <FreshDialog m={m} onClose={() => setFresh(false)} />}
      {dialog === 'notes' && <NotesDialog m={m} onClose={() => setDialog(null)} />}
      {dialog === 'mcp' && <McpDialog m={m} onClose={() => setDialog(null)} />}
    </header>
  )
}

// The sessions this one started, archived ones last, each with what it cost. Hover shows them, a
// click keeps them open, and a click on one shows it. Each one is a link, so Cmd+click opens it in a new tab. Under them: what this session and all the
// sessions under it cost (their children too), this session alone, both together, and, for a child,
// that with the sessions above it.
function ChildrenButton({ m }: { m: SessionMeta }) {
  const all = useStore().sessions
  const kids = all.filter((x) => x.parentId === m.id)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.createdAt - b.createdAt)
  const tree = [m]
  for (let i = 0; i < tree.length; i++) tree.push(...all.filter((x) => x.parentId === tree[i].id && !tree.includes(x)))
  const above: SessionMeta[] = []
  for (let p = all.find((x) => x.id === m.parentId); p && p !== m && !above.includes(p); p = all.find((x) => x.id === p!.parentId)) above.push(p)
  const [hover, setHover] = useState(false)
  const [pinned, setPinned] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pinned) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setPinned(false) }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [pinned])
  const open = hover || pinned
  // The list ends at the button's right edge. In the narrow head the button is near the left edge of
  // the window: the list then moves right until all of it is in the window.
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const place = () => {
      el.style.right = ''
      const left = Math.max(0, el.closest('.session-main')?.getBoundingClientRect().left ?? 0) + 8
      const over = left - el.getBoundingClientRect().left
      if (over > 0) el.style.right = `${-over}px`
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    addEventListener('resize', place)
    return () => { ro.disconnect(); removeEventListener('resize', place) }
  }, [open])
  if (!kids.length) return null
  const go = (id: string) => { setPinned(false); setHover(false); select(id) }
  return (
    <div className="menu-wrap" ref={box} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button className={`icon-tall${pinned ? ' pinned' : ''}`} aria-label={`Children: ${kids.length}`} aria-expanded={open} onClick={() => setPinned(!pinned)}>
        <ChildrenIcon size={15} />{kids.length}
      </button>
      {open && (
        <div className="menu children-pop" ref={list}>
          {kids.map((k) => (
            <a key={k.id} className={`child-row${k.archived ? ' archived' : ''}`} href={sessionUrl(k.id, k)} draggable={false}
              onClick={(e) => { if (newTab(e)) return; e.preventDefault(); go(k.id) }}>
              <Mascot status={k.status} look={k.look} fatigue={fatigue(k.context.used, k.context.window)} size={18} child />
              <span className="child-title">{k.title}</span>
              <span className="muted">{k.archived ? 'archived' : STATUS_LABEL[k.status]}</span>
              <span className="muted child-cost">{spendOf(k)?.label ?? ''}</span>
            </a>
          ))}
          <div className="children-total" data-pid="children-total">
            <span className="muted">All children</span><span className="muted child-cost">{spendOfAll(tree.slice(1)) ?? '–'}</span>
            <span className="muted">This session</span><span className="muted child-cost">{spendOfAll([m]) ?? '–'}</span>
            <span className="grand">Grand total</span><span className="grand child-cost">{spendOfAll(tree) ?? '–'}</span>
            {above.length > 0 && <><span>Total with all parents</span><span className="child-cost">{spendOfAll([...above, ...tree]) ?? '–'}</span></>}
          </div>
        </div>
      )}
    </div>
  )
}

// The menu, or its autopilot panel, or closed.
type Menu = null | 'list' | 'autopilot'

// The permission mode, autopilot, Archive and the rest, out of the way behind one button. Stop is
// in the composer.
function SessionMenu({ m, open, setOpen, onPublish, onDialog }: { m: SessionMeta; open: Menu; setOpen(v: Menu): void; onPublish(): void; onDialog(d: 'notes' | 'mcp' | 'fresh'): void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(null) }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [open])
  const act = (f: () => unknown) => () => { setOpen(null); void f() }
  const worker = m.kind === 'worker'
  // Permission mode and Workspace: each a submenu at the menu's left, while the pointer is on the
  // item or the submenu (a tap opens it too).
  const [sub, setSub] = useState<null | 'mode' | 'ws'>(null)
  useEffect(() => setSub(null), [open])
  const subMenu = (key: 'mode' | 'ws', icon: React.ReactNode, label: React.ReactNode, list: React.ReactNode) => (
    <div key={key} className="menu-sub-wrap" onMouseEnter={() => setSub(key)} onMouseLeave={() => setSub(null)}>
      <button className={`menu-sub${sub === key ? ' on' : ''}`} onClick={() => setSub(sub === key ? null : key)}>{icon}<span>{label}</span><ChevronIcon size={11} /></button>
      {sub === key && <div className="menu menu-side">{list}</div>}
    </div>
  )
  const send = worker ? sendItems(m) : []
  const ap = m.autopilot
  const notes = notesItem(m, useStore().settings.keepWarmMax)
  const items = [
    // The mode that is on names the item; the submenu has them all.
    worker && subMenu('mode', <ModeIcon size={14} />, MODES.find((x) => x.v === m.permissionMode)?.label ?? 'Permission mode', <>
      <div className="menu-label">Permission mode</div>
      {MODES.map((x) => (
        <button key={x.v} className="menu-check" onClick={act(() => api(`/api/sessions/${m.id}`, 'PATCH', { permissionMode: x.v }))}>
          <span>{m.permissionMode === x.v && <CheckIcon size={13} />}</span>{x.label}
        </button>
      ))}
    </>),
    worker && <button key="autopilot" className={autopilotOn(m) ? 'autopilot-on' : ''} onClick={() => setOpen('autopilot')}>
      <AutopilotIcon size={14} />{autopilotOn(m) ? `Autopilot · ${budgetLabel(ap!.unit, Math.max(0, ap!.budget - ap!.used))} left` : 'Autopilot'}
    </button>,
    send.length > 0 && subMenu('ws', <WorkspaceIcon size={14} />, 'Workspace', send.map((x) => <button key={x.label} className="menu-icon-item" onClick={act(x.run)}>{x.icon}{x.label}</button>)),
    worker && <hr key="sep2" />,
    worker && m.started && <button key="notes" className={`menu-notes${notes.warn ? ' warn' : notes.busy ? ' busy' : ''}`} data-tip={notes.tip || undefined} onClick={act(() => onDialog('notes'))}><NotesIcon size={14} />{notes.label}</button>,
    worker && !m.provider && m.mcp && <button key="mcp" className={m.mcp.missing ? 'warn' : ''} onClick={act(() => onDialog('mcp'))}><PlugIcon size={14} />{m.mcp.missing ? 'MCPs · Refresh?' : `MCPs · ${m.mcp.on.length || 'none'}`}</button>,
    // A session that started with --chrome keeps it: only one turned on later can go off.
    worker && !hasChrome(m.flags) && <button key="chrome" aria-pressed={!!m.chrome} onClick={act(() => api(`/api/sessions/${m.id}/chrome`, 'POST', { on: !m.chrome }))}>
      <ChromeIcon size={14} />{chromeName(providerOf(m))}{m.chrome && <CheckIcon className="menu-on" size={13} />}
    </button>,
    <button key="fresh" disabled={m.status === 'working' || m.status === 'permission' || !m.started} onClick={act(() => onDialog('fresh'))}><FreshIcon size={14} />Start fresh from notes</button>,
    worker && <button key="publish" onClick={act(onPublish)}><ShareIcon size={14} />{m.share ? 'Published transcript' : 'Publish transcript'}</button>,
    worker && !m.archived && <button key="archive" onClick={act(() => api(`/api/sessions/${m.id}`, 'PATCH', { archived: true }))}><ArchiveBoxIcon size={14} />Archive</button>,
    worker && m.archived && <button key="reopen" onClick={act(() => api(`/api/sessions/${m.id}`, 'PATCH', { archived: false }))}><ArchiveRestoreIcon size={14} />Reopen</button>,
    worker && m.archived && <button key="delete" className="danger" title={m.provider ? 'Remove from Codinger' : 'Remove from Codinger (it stays in Resume)'} onClick={act(async () => { if (await confirmDialog({ title: `Delete “${m.title}” from Codinger?`, body: m.provider ? `${PROVIDER_NAMES[m.provider].cli} keeps its own transcript, but Codinger cannot open it again yet.` : 'Claude Code keeps its own transcript, so you can still find it under Resume.', action: 'Delete', danger: true })) return api(`/api/sessions/${m.id}`, 'DELETE').then(deselect) })}><TrashIcon size={14} />Delete</button>,
  ].filter(Boolean)
  // Press, drag to an item and release to choose it, as in a native menu (pressMenu.ts).
  const pressed = useRef(false)
  const press = (e: React.PointerEvent) => {
    if (open) return
    pressMenu(e, { box: box.current, button: '.icon-tall', pressed, open: () => setOpen('list'), close: () => setOpen(null) })
  }
  const toggle = () => {
    if (pressedClick(pressed)) return
    setOpen(open ? null : 'list')
  }
  if (!items.length) return null
  return (
    <div className="menu-wrap" ref={box}>
      <button className={`icon-tall${open ? ' on' : ''}`} aria-label="More" onPointerDown={press} onClick={toggle}><MoreVIcon size={15} /></button>
      {open === 'list' && <div className="menu icon-menu">{items}</div>}
      {open === 'autopilot' && <AutopilotPanel m={m} onClose={() => setOpen(null)} />}
    </div>
  )
}

// This session's tasks that still run (server/tasks.ts), at the bottom of the
// chat whatever is in view; a click shows a task's log. An ended one moves into
// the transcript (Transcript.tsx, TaskEnd). Before them: Claude Code's own background
// work (bg, SessionMeta.background), which has no log here.
function RunningTasks({ sid, bg = [] }: { sid: string; bg?: BgTask[] }) {
  const { tasks } = useStore()
  useNow(10_000)
  const [open, setOpen] = useState<string | null>(null)
  const running = tasks.filter((t) => t.sid === sid && !t.ended)
  // Ended, and the agent has not heard yet: the result goes with your next message.
  const waiting = tasks.filter((t) => t.sid === sid && t.ended && !t.told)
  if (!running.length && !waiting.length && !bg.length && !open) return null
  return (
    <div className="running-tasks">
      {bg.map((t) => <BgPill key={t.id} sid={sid} t={t} />)}
      {running.map((t) => (
        <button key={t.id} className="running-task" title={`${t.command}${t.progress?.label ? `\n${t.progress.label}: ${t.progress.pct}%` : ''}\nShow its log`} onClick={() => setOpen(t.id)}
          style={t.progress ? { '--pct': `${t.progress.pct}%` } as React.CSSProperties : undefined}>
          <span className="task-dot running" /><span className="rt-title">{t.title}</span>
          {t.progress && <span className="task-pct">{t.progress.pct}%</span>}
          <span className="muted">{minutes(Date.now() - t.started)}</span>
        </button>
      ))}
      {waiting.map((t) => (
        <button key={t.id} className="running-task waiting" title={`${t.notify === 'next' ? 'This result goes to the agent with your next message.' : 'This result goes to the agent when its turn ends, or with your next message.'}\nShow its log`} onClick={() => setOpen(t.id)}>
          <StateMark t={t} /><span className="rt-title">Task result: {t.title}</span>
        </button>
      ))}
      {open && <TasksDialog first={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

// A task that Claude Code runs in the background (an agent, a shell command, a monitor). The agent
// gets a turn when it ends. A click on an agent opens its Agent call in the transcript, with
// what it does so far (Transcript.tsx, AgentTool).
const bgAgent = (t: BgTask) => t.type === 'local_agent' || t.type === 'remote_agent' || t.type === 'in_process_teammate'
function BgPill({ sid, t }: { sid: string; t: BgTask }) {
  useStore()
  const agent = bgAgent(t)
  const what = agent ? `A background agent${t.agent && t.agent !== 'general-purpose' ? ` (${t.agent})` : ''}` : t.type === 'local_bash' ? 'A background command' : 'Background work'
  const call = agent ? agentCallOf(sid, t.id) : undefined
  const inner = <>
    {agent ? <BotIcon size={13} /> : <TerminalIcon size={13} />}
    <span className="rt-title">{t.label || (agent ? 'Agent' : 'Command')}</span>
    <span className="muted">{minutes(Date.now() - t.since)}</span>
  </>
  const tip = `${what} of this session. When it ends, the agent gets a turn.`
  return call
    ? <button className="running-task bg-task" data-tip={`${tip} Click to see what it does.`} onClick={() => revealTool(sid, call)}>{inner}</button>
    : <span className="running-task bg-task" data-tip={tip}>{inner}</span>
}

// Messages from other sessions that wait: for the end of this turn, or, past the limit, for your OK.
// Each is a pill in the queue row; a click opens the message above it.
function Mailbox({ m }: { m: SessionMeta }) {
  const { sessions } = useStore()
  const [open, setOpen] = useState<string | null>(null)
  // The text of the message you change, while you change it.
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => setDraft(null), [open])
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null) }
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc) }
  }, [open])
  // A request to read this session is not a message: it shows as a permission block in the
  // session that asks (ReadAsk), not here.
  const mail = (m.mail ?? []).filter((y) => !y.read)
  if (!mail.length) return null
  const name = (x: Mail) => sessions.find((s) => s.id === idFrom(machineOf(m.id), x.from))?.title ?? x.title
  const act = (id: string, send: boolean) => { setOpen(null); void api(`/api/sessions/${m.id}/mail/${id}`, 'POST', { send }) }
  const now = (id: string) => { setOpen(null); void api(`/api/sessions/${m.id}/mail/${id}`, 'POST', { now: true }) }
  const save = (id: string, text: string) => { setDraft(null); void api(`/api/sessions/${m.id}/mail/${id}`, 'POST', { text }) }
  const x = mail.find((y) => y.id === open)
  // A message from a session (not Codinger's note) that waits for the end of a turn: you can change
  // its text, and in a Claude Code session send it into the turn now.
  const own = x && !x.idle && !x.decided && !x.waits
  const inTurn = m.status === 'working' || m.status === 'permission' || !!m.compacting
  const canNow = own && !x.held && !x.step && inTurn && providerOf(m) === 'claude'
  return (
    <span className="mail-pills" ref={ref}>
      {mail.map((y) => (
        <button key={y.id} className={`chip mail-pill${y.held ? ' held' : ''}${y.id === open ? ' on' : ''}`} onClick={() => setOpen(y.id === open ? null : y.id)}>
          <MailIcon size={12} /><span className="mail-pill-name">{y.idle ? `${name(y)} is idle` : name(y)}</span>
        </button>
      ))}
      {x && (
        <div className={`mail-pop${x.held ? ' held' : ''}`}>
          <div className="inbox-head">
            <span className="inbox-from"><MailIcon size={12} /> {x.idle ? `${name(x)} is idle` : x.replyTo ? `Reply from ${name(x)}` : `From ${name(x)}`}</span>
            <span className="inbox-on">
              {x.cross ? `Waits for your OK: ${name(x)} is in another workspace and asks to write here.` : x.reopens ? `Waits for your OK: ${name(x)} asks to take this session out of the archive with this message.` : x.cold ? `Waits for your OK: ${name(x)} asks to write here, and this session's prompt cache expired.` : x.held ? `Waits for your OK: ${name(x)} sent ${MAX_RUN} messages in a row here, and you wrote in neither session since.` : x.step ? `Goes in when ${name(x)} goes on or ends its turn` : 'Goes in when this turn ends'}
            </span>
            {x.held && <button className="link" onClick={() => act(x.id, true)}>Send</button>}
            {canNow && draft == null && <button className="link" title="It goes into this turn now, as your own message during a turn" onClick={() => now(x.id)}>Send now</button>}
            {own && draft == null && <button className="link" onClick={() => setDraft(x.text)}>Edit</button>}
            <button className="icon-btn" title="Discard the message" onClick={() => act(x.id, false)}><XIcon size={13} /></button>
          </div>
          {draft != null
            ? <div className="mail-edit">
                <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && draft.trim()) { e.preventDefault(); save(x.id, draft) } if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) } }} />
                <div className="mail-edit-bar">
                  <button className="link" onClick={() => setDraft(null)}>Cancel</button>
                  <button className="primary" disabled={!draft.trim()} onClick={() => save(x.id, draft)}>Save</button>
                </div>
              </div>
            : x.text && <div className="mail-text">{x.edited && <span className="muted">(changed) </span>}{x.text}</div>}
        </div>
      )}
    </span>
  )
}

// Typing "/" at the start of the composer lists the session's slash commands:
// Claude Code's built-ins, your skills and the project's own.
function useSlashMenu(sid: string, text: string, setText: (t: string) => void) {
  const [cmds, setCmds] = useState<SlashCommand[] | null>(null)
  const [index, setIndex] = useState(0)
  const [closedFor, setClosedFor] = useState<string | null>(null)
  const m = /^\/([\w:.-]*)$/.exec(text)
  const typing = !!m && closedFor !== text
  useEffect(() => { setCmds(null) }, [sid])
  useEffect(() => { if (typing && !cmds) void api<SlashCommand[]>(`/api/sessions/${sid}/commands`, 'GET').then(setCmds).catch(() => {}) }, [typing, cmds, sid])
  const q = (m?.[1] ?? '').toLowerCase()
  const matches = !typing || !cmds ? [] : cmds
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name))
    .slice(0, 50)
  useEffect(() => setIndex(0), [q])
  const pick = (c: SlashCommand) => setText(`/${c.name} `)
  const onKey = (e: React.KeyboardEvent) => {
    if (!matches.length) return false
    if (e.key === 'ArrowDown') { setIndex((i) => (i + 1) % matches.length); return true }
    if (e.key === 'ArrowUp') { setIndex((i) => (i - 1 + matches.length) % matches.length); return true }
    if ((e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey)) && matches[index]) { pick(matches[index]); return true }
    if (e.key === 'Escape') { setClosedFor(text); return true }
    return false
  }
  const menu = matches.length > 0 && (
    <div className="slash-menu" onMouseDown={(e) => e.preventDefault()}>
      {matches.map((c, i) => (
        <button key={c.name} className={i === index ? 'on' : ''} onMouseEnter={() => setIndex(i)} onClick={() => pick(c)} ref={i === index ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
          <span className="slash-name">/{c.name}{c.argumentHint && <span className="muted"> {c.argumentHint}</span>}</span>
          <span className="slash-desc">{c.description}</span>
        </button>
      ))}
    </div>
  )
  return { onKey, menu }
}

// What you set aside for this message: each one to look at again or take back.
function DismissedChip({ sid }: { sid: string }) {
  const [open, setOpen] = useState(false)
  const list = draftsOf(sid).flatMap((d) => d.kind === 'dismiss' ? [d] : [])
  useEffect(() => { if (!list.length) setOpen(false) }, [list.length])
  return (
    <span className="dismissed-wrap">
      <button className="chip open-chip" onClick={() => setOpen(!open)}>{list.length} dismissed</button>
      {open && (
        <div className="dismissed-list">
          {list.map((d) => (
            <div key={d.id}>
              <button className="link" title={d.label} onClick={() => revealItem(d.key)} dangerouslySetInnerHTML={{ __html: renderInline(d.label) }} />
              <button className="icon-btn" title="Undo" onClick={() => undismissItem(sid, d.key)}><UndoIcon size={13} /></button>
            </div>
          ))}
        </div>
      )}
    </span>
  )
}

// A session keeps its system prompt (server/session.ts). When Codinger builds another one now
// (an update, AGENTS.md, Settings), you choose: take it, at the price of a full cache write, or ignore it.
// With an expired cache the next start takes it by itself, for free, so the notice waits for a warm cache.
function PromptNotice({ m }: { m: SessionMeta }) {
  useStore()   // the dollars-or-percent choice
  const now = useNow()
  const [busy, setBusy] = useState(false)
  if (!m.promptChanged) return null
  const cache = cacheOf(m, now)
  if (!m.context.used || cache.left == null || cache.cold) return null
  const choose = async (ignore: boolean) => {
    setBusy(true)
    try { await api(`/api/sessions/${m.id}/prompt`, 'POST', ignore ? { ignore: true } : {}) } finally { setBusy(false) }
  }
  return (
    <div className="cache-guard prompt-notice">
      <span>
        <b>The system prompt changed elsewhere.</b> Update it in this session?{' '}
        It will cause a full cache rewrite of {kTokens(m.context.used)} tokens at about <button className="link" title="Show as dollars, tokens, or % of 5-hour or weekly limit" onClick={toggleMoney}><b>{moneyLong(cache.dollars.cold)}</b></button>.
        {' '}If you ignore it, the session gets it after its cache expires, for free.
      </span>
      <button className="link" disabled={busy} onClick={() => void choose(true)}>Ignore</button>
      <button className="primary" disabled={busy} onClick={() => void choose(false)}>Update</button>
    </div>
  )
}

// On a phone the word goes, for room.
const resolve = (n: number) => <>Resolve {n}<span className="not-phone not-narrow"> {n === 1 ? 'issue' : 'issues'}</span> ↑</>

export function Composer({ m, attachRef }: { m: SessionMeta; attachRef?: React.RefObject<((files: File[]) => void) | null> }) {
  useStore()
  useKey(composerKey(m.id))
  const c = composerOf(m.id)
  const drafts = draftsOf(m.id).filter(hasContent)
  const reactions = drafts.filter((d) => (d.kind === 'note' || d.kind === 'artifact') && isReaction(d.text) && !d.images.length).length
  const notes = drafts.filter((d) => d.kind === 'note' || d.kind === 'artifact' || d.kind === 'line').length - reactions
  const verdicts = drafts.filter((d) => d.kind === 'verdict').length
  const answers = drafts.filter((d) => d.kind === 'answer').length
  const dismissed = drafts.filter((d) => d.kind === 'dismiss').length
  const done = drafts.filter((d) => d.kind === 'done' && d.code == null).length
  const results = drafts.filter((d) => d.kind === 'done' && d.code != null).length
  const boardReplies = drafts.filter((d) => d.kind === 'board').length
  const [sending, setSending] = useState(false)
  const busy = m.status === 'working' || m.status === 'permission'
  // Sending while questions or items are still open warns once; sending again
  // leaves the rest open for later (not dismissed).
  const open = useItems(m.id).filter((i) => i.status === 'open')
  // An item marked critical has to get a comment with text (or Done) before anything goes, a slash command too.
  const critical = open.filter((i) => i.kind === 'consider' && i.critical)
  const [warned, setWarned] = useState(false)
  useEffect(() => { if (!open.length) setWarned(false) }, [open.length])
  useEffect(() => setWarned(false), [m.id])
  const slash = useSlashMenu(m.id, c.text, (text) => setComposer(m.id, { text }))
  const isCommand = isSlash(c)
  // Messages from other sessions that wait for the end of the turn go in with any send; with
  // nothing of yours, Send sends only them. A slash command goes alone.
  const { n, mail, total } = sendCount(m.id)
  // A send that would re-cache a big, expired context waits for "Send anyway" in the bar above.
  const now = useNow()
  const cache = cacheOf(m, now)
  const costly = cache.blocked && (!isCommand || /^\/compact\b/.test(c.text.trim()))
  const [nudge, setNudge] = useState(0)
  // all: three presses of Send in a row send past the cache guard and the open-items warning.
  // An item marked critical still stops the send.
  const send = async (force = false, all = false) => {
    if (critical.length) { revealItem(critical[0].key); return }
    if (!total || sending) return
    if (costly && !force) { setNudge((x) => x + 1); return }
    if (!isCommand && n && open.length && !warned && !all) { setWarned(true); revealItem(open[0].key); return }
    presses.current = []
    setSending(true)
    // At the press, not when the server answers: it takes the place of the button's own sound.
    if (!isCommand || c.text.trim() !== '/freshen') playGesture('send')
    try {
      if (isCommand && c.text.trim() === '/freshen') { openFresh(m.id); setComposer(m.id, { text: '' }) }
      else if (isCommand) {
        // A slash command has to be the whole message; queued replies wait for the next one.
        await api(`/api/sessions/${m.id}/send`, 'POST', { parts: [{ kind: 'text', text: c.text.trim() }] })
        setComposer(m.id, { text: '' })
      } else await sendQueued(m.id, n ? open.map((i) => ({ key: i.key, label: i.label })) : [], mail > 0)
    } finally { setSending(false) }
  }
  // Cmd+Enter or a click on Send: the third press within 2.5 seconds is "Send anyway".
  const presses = useRef<number[]>([])
  const submit = () => {
    const t = Date.now()
    presses.current = [...presses.current.filter((x) => t - x < 2500), t]
    if (presses.current.length >= 3) void send(true, true)
    else void send()
  }
  // Cmd+Enter in a comment box (Inputs.tsx sendFromComment): the first press only jiggles Send,
  // and with open items it turns Send into "Send anyway". The second press within 3 seconds sends,
  // past the open-items warning; with an expired cache it nudges the cache guard, and the third
  // press sends anyway, as in the message box. Critical items still stop it.
  const sendBtn = useRef<HTMLButtonElement>(null)
  const fromComment = useRef(() => {})
  fromComment.current = () => {
    if ((!total && !critical.length) || sending) return
    const t = Date.now()
    presses.current = [...presses.current.filter((x) => t - x < 3000), t]
    if (presses.current.length >= 3) { void send(true, true); return }
    if (presses.current.length === 2) { void send(false, true); return }
    if (!isCommand && n && open.length) setWarned(true)
    const b = sendBtn.current
    if (b) { b.classList.remove('jiggle'); void b.offsetWidth; b.classList.add('jiggle') }
  }
  useEffect(() => {
    const go = () => fromComment.current()
    commentSends.set(m.id, go)
    return () => { if (commentSends.get(m.id) === go) commentSends.delete(m.id) }
  }, [m.id])
  // The Send button of the board (Board.tsx) sends the same queue, with the same checks.
  const submitRef = useRef(submit)
  submitRef.current = submit
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ sid: string }>).detail.sid === m.id) submitRef.current() }
    window.addEventListener('codinger:send', on)
    return () => window.removeEventListener('codinger:send', on)
  }, [m.id])
  return (
    <div className="composer">
      <RunningTasks sid={m.id} bg={m.background} />
      {(!!m.mail?.length || notes > 0 || verdicts > 0 || reactions > 0 || answers > 0 || dismissed > 0 || done > 0 || results > 0 || boardReplies > 0 || open.length > 0) && (
        <div className="queue">
          <Mailbox m={m} />
          {verdicts > 0 && <span className="chip static">{verdicts} {verdicts === 1 ? 'verdict' : 'verdicts'}</span>}
          {notes > 0 && <span className="chip static">{notes} {notes === 1 ? 'comment' : 'comments'}</span>}
          {reactions > 0 && <span className="chip static">{reactions} {reactions === 1 ? 'reaction' : 'reactions'}</span>}
          {answers > 0 && <span className="chip static">{answers} {answers === 1 ? 'answer' : 'answers'}</span>}
          {done > 0 && <span className="chip static">{done} done</span>}
          {results > 0 && <span className="chip static">{results} run {results === 1 ? 'result' : 'results'}</span>}
          {boardReplies > 0 && <button className="chip" onClick={() => { setPanel(m.id, { tab: 'board' }); changed() }}>{boardReplies} board {boardReplies === 1 ? 'reply' : 'replies'}</button>}
          {dismissed > 0 && <DismissedChip sid={m.id} />}
          {open.length > 0 && <button className={`chip open-chip${warned ? ' warn' : ''}`} onClick={() => revealItem(open[0].key)}>{open.length} open</button>}
        </div>
      )}
      <PromptNotice m={m} />
      <FreshOffer m={m} open={open.length} />
      {costly && total > 0 && (
        <div key={nudge} className={`cache-guard${nudge ? ' nudge' : ''}`}>
          <span>
            <b>The prompt cache expired {minutes(-(cache.left ?? 0))} ago.</b> This message writes {kTokens(m.context.used)} tokens to the cache again.{' '}
            That costs about <button className="link" title="Show as dollars, tokens, or % of 5-hour or weekly limit" onClick={toggleMoney}><b>{moneyLong(cache.dollars.cold)}</b></button>
            {isShare() && shareOf(cache.dollars.cold) != null && limitLeft() != null && <> ({pct(limitLeft()!)} left)</>}, about {cache.times}× a message sent while the cache is warm ({moneyLong(cache.dollars.warm)}).
            {isShare() && shareOf(cache.dollars.cold) == null && <> Codinger is still measuring how much of your usage limit that is.</>}
          </span>
          <button className="primary" disabled={sending} onClick={() => void send(true)}>Send anyway</button>
        </div>
      )}
      <div className="composer-row">
        {slash.menu}
        <RichInput
          value={c.text}
          onChange={(text) => setComposer(m.id, { text })}
          images={c.images}
          onImages={(images) => setComposer(m.id, { images })}
          placeholder={`Message ${PROVIDER_NAMES[m.provider ?? 'claude'].name}`}
          // A session you open is ready to type in; on a touch screen the keyboard would cover it.
          autoFocus={!matchMedia('(pointer: coarse)').matches}
          onSubmit={submit}
          onKey={slash.onKey}
          minRows={1}
          machine={machineOf(m.id)}
          uploadDir={m.cwd}
          attachRef={attachRef}
        />
        {busy && <button className="stop danger" aria-label="Stop" onClick={() => void api(`/api/sessions/${m.id}/interrupt`)}><StopIcon size={12} /><span className="not-phone not-narrow">Stop</span></button>}
        <button ref={sendBtn} onAnimationEnd={(e) => e.currentTarget.classList.remove('jiggle')} className={`primary send${critical.length ? ' critical' : ''}`} disabled={(!total && !critical.length) || sending} onClick={submit} title={costly ? 'Prompt cache expired: use Send anyway above' : undefined}>
          {/* In a narrow main area, plain Send is a paper airplane (styles.css, @container main). */}
          {sending ? 'Sending…' : critical.length ? resolve(critical.length) : isCommand ? 'Run' : open.length && n ? (warned ? 'Send anyway' : resolve(open.length)) : <><SendIcon className="send-icon" size={15} /><span className="not-narrow">Send</span>{(total > 1 || (!n && mail > 0)) && <span>{total}</span>}{!n && mail > 0 && <span className="not-narrow">{mail === 1 ? 'message' : 'messages'}</span>}</>}
        </button>
      </div>
    </div>
  )
}

// Files dropped anywhere in the chat go to the message box: images into the text,
// other files into the session's directory (Inputs.tsx).
// width: in a swapped layout (SessionView), the conversation is the narrow column at the side.
function DropZone({ m, width, children }: { m: SessionMeta; width?: number; children(attachRef: React.RefObject<((files: File[]) => void) | null>): React.ReactNode }) {
  const attachRef = useRef<((files: File[]) => void) | null>(null)
  const [over, setOver] = useState(false)
  const depth = useRef(0)   // dragenter and dragleave come for each child the pointer crosses
  const files = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  const reset = () => { depth.current = 0; setOver(false) }
  return (
    <div
      className="session-main"
      style={width ? { width } : undefined}
      onDragEnter={(e) => { if (files(e)) { depth.current++; setOver(true) } }}
      onDragLeave={(e) => { if (files(e) && --depth.current <= 0) reset() }}
      onDragOver={(e) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDrop={(e) => {
        if (!files(e)) return
        reset()
        // A drop on the message box itself already went in where it fell.
        if (e.defaultPrevented) return
        e.preventDefault()
        attachRef.current?.([...e.dataTransfer.files])
      }}
    >
      {children(attachRef)}
      {over && (
        <div className="drop-zone">
          <div className="drop-card">
            <ClipIcon size={22} />
            <b>Drop to add to the chat</b>
            <span className="muted">Files go into <span className="mono">{shortPath(m.cwd, machineOf(m.id))}</span>; images go into the message.</span>
          </div>
        </div>
      )}
    </div>
  )
}

export function SessionView({ id, extra }: { id: string; extra?: React.ReactNode }) {
  const st = useStore()
  const m = st.sessions.find((s) => s.id === id)
  useEffect(() => { void loadEvents(id) }, [id])
  const items = useItems(id)
  // The panel beside the session (SidePanel.tsx): the tab you left open, Preview whenever the agent
  // shows something, and Files whenever you click a path in a reply. A tab this session has
  // nothing for does not show. Each session has its own tab, wide and width; the tab and wide of
  // the selected one are in the page's address (url.ts).
  useEditedApps(id, m?.status === 'working')
  const canPreview = hasPreview(id)
  // Every session has a board (Board.tsx); an empty one offers to ask the agent for one.
  const tabs = (['board', 'items', 'files', 'preview'] as const).filter((t) => t === 'files' || t === 'board' || (t === 'preview' ? canPreview : items.length > 0))
  const panel = panelOf(id)
  const tab = panel.tab && tabs.includes(panel.tab) ? panel.tab : null
  const setTab = (t: PanelTab | null) => { setPanel(id, { tab: t }); changed() }
  const togglePanel = () => setTab(tab ? null : panel.last && tabs.includes(panel.last) ? panel.last : tabs[0])
  const [panelW, setPanelW] = useWidth(`panel.${id}`, 440)
  // Where the session is too narrow for the conversation beside the panel, the panel takes its place.
  const body = useRef<HTMLDivElement>(null)
  const [bodyW, setBodyW] = useState(0)
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const ro = new ResizeObserver(() => setBodyW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!m])
  // Swapped (panel.swap): the panel takes the large space and the conversation the column at the
  // side, at the same width. The column at the side gets narrower as the session does, down to its
  // least width; past that the panel takes the full width.
  const swap = !!tab && !!panel.swap
  const left = panelLeft(panel)   // the panel is at the left of the conversation
  const fit = bodyW > 0 ? Math.min(panelW, bodyW - (swap ? PANEL_MIN : CONVERSATION_MIN)) : panelW
  const auto = fit < (swap ? CHAT_SIDE_MIN : PANEL_MIN)
  const wide = !!tab && (panel.wide || auto)
  // A tap on the tab that shows: in Files, closes the file on view; in Board, goes from the filed items back to the board. It does not hide the panel.
  const again = (t: PanelTab) => {
    if (t === 'board' && state.boardFiled[id]) { state.boardFiled = { ...state.boardFiled, [id]: false }; changed() }
    if (t === 'files' && state.fileOpen[id]) {
      const { [id]: _, ...rest } = state.fileOpen
      state.fileOpen = rest
      changed()
    }
  }
  const toggleWide = () => { setPanel(id, { wide: !panel.wide }); changed() }
  // Swap sizes, and the narrow column stays on its side. A drop at the far end (across) moves the
  // panel to the other side at its own size.
  const toggleSwap = () => { setPanel(id, { swap: !swap, left: !left, wide: false }); changed() }
  const moveAcross = () => { setPanel(id, { left: !left, wide: false }); changed() }
  // A click on the splitter hides the column at the side, as on the sidebar's: the panel, or (swapped)
  // the conversation. The strip in its place shows it again.
  const hideSide = () => { if (swap) setPanel(id, { wide: true }); else setPanel(id, { tab: null }); changed() }
  // A page that the agent shows opens its tab when it comes (store.ts, agentShows).
  if (!m) return <div className="empty">No such session.</div>
  if (m.locked) return <LockedNote what="session" title={m.title} machine={machineOf(m.id)} />
  const open = items.filter((i) => i.status === 'open')
  return (
    <div className="session">
      <SessionHeader m={m} extra={<>
        {extra}
      </>} end={
        <button className={`panel-toggle icon-tall${tab ? ' on' : ''}`} data-tip={tab ? 'Hide the panel' : 'Show the panel: board, issues, files, artifacts'} onClick={togglePanel}><PanelIcon size={15} />{open.length > 0 && <ItemCount items={open} />}</button>
      } />
      <div ref={body} className={`session-body${wide ? ' panel-wide' : swap ? ' panel-swap' : ''}${tab && left ? ' panel-left' : ''}`}>
        <DropZone m={m} width={swap && !wide ? fit : undefined}>
          {(attachRef) => <>
            <Transcript sid={id} />
            {/* A machine that shares this session's workspace to read only (server/sharing.ts). */}
            {m.readOnly ? <p className="muted read-only-note">You can read this session. {labelOf(machineOf(m.id))} does not let you use it.</p> : <Composer m={m} attachRef={attachRef} />}
          </>}
        </DropZone>
        {tab && <>
          {!wide && <Splitter width={fit} setWidth={setPanelW} min={swap ? CHAT_SIDE_MIN : PANEL_MIN} max={Math.max(PANEL_MIN, bodyW - (swap ? PANEL_MIN : CONVERSATION_MIN))} initial={440} reverse={swap === left}
            tip="Drag to resize · click to hide" onClick={hideSide} />}
          <SidePanel m={m} tab={tab} tabs={tabs} width={fit} full={bodyW} wide={wide} auto={auto} swap={swap} onTab={(t) => t === tab ? again(t) : setTab(t)} onWide={toggleWide} onSwap={toggleSwap} onAcross={moveAcross} onHide={() => setTab(null)} />
          {wide && !auto && <Reveal side={left ? 'right' : 'left'} label="Show the conversation" pid="chat-reveal" onClick={() => { setPanel(id, { wide: false }); changed() }} />}
        </>}
        {!tab && <Reveal side={left ? 'left' : 'right'} label="Show the panel: issues, artifacts, files" pid="panel-reveal" onClick={togglePanel} />}
      </div>
    </div>
  )
}

// The least widths of the conversation and of the panel beside it.
const CONVERSATION_MIN = 380
const PANEL_MIN = 260
const CHAT_SIDE_MIN = 300   // the conversation in the column at the side (swapped)
