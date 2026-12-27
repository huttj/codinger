import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSegCorners } from '../segCorners.ts'
import { useEscape } from '../escape.ts'
import type { ImageRef, PermissionMode, SessionMeta } from '../../../shared/types.ts'
import { api, currentMachine, folderWorkspace, globalId, groupWsOf, localId, LOCAL, machineList, machineOf, media, newThingWs, select, setComposer, state, workspaces } from '../store.ts'
import { mfetch } from '../e2e.ts'
import { uploadImage } from '../util.ts'
import { splitImages } from '../../../shared/images.ts'
import { DirPicker } from './DirPicker.tsx'
import { FlagPicker } from './FlagPicker.tsx'
import { McpPicker } from './McpDialog.tsx'
import { SessionPicker } from './SessionPicker.tsx'
import { focusField, RichInput } from './Inputs.tsx'
import { ChevronIcon } from './Icons.tsx'
import { confirmDialog } from './ConfirmDialog.tsx'
import { WorkspaceField } from './Workspaces.tsx'
import { FAMILIES, modelLabel, parseModel, VERSIONS } from '../../../shared/models.ts'
import { effortLabel, PROVIDER_NAMES, type ModelFamily, type ModelVersion, type ProviderId, type ProviderInfo } from '../../../shared/providers.ts'
import { AgentLogo } from './AgentLogos.tsx'
import { Select } from './Select.tsx'

// The title and first message you typed and didn't send, kept as you type: closing the dialog
// (Esc, Cancel, a reload) loses nothing, and the next new session starts with it. Images are links
// in the message (shared/images.ts); machine: the one that has their files.
const DRAFT = 'codinger.newSession.draft'
type Draft = { title: string; prompt: string; machine: string }
function readDraft(): Draft | null {
  try { const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as Draft | null; return d && (d.prompt || d.title) ? d : null } catch { return null }
}
function writeDraft(d: Draft | null) {
  try { if (d && (d.prompt.trim() || d.title.trim())) localStorage.setItem(DRAFT, JSON.stringify(d)); else localStorage.removeItem(DRAFT) } catch { /* no storage: nothing kept */ }
}

// Copies the images in a message from one machine to another. Returns the message with their links there.
async function copyImages(text: string, from: string, to: string): Promise<string> {
  const urls = new Set(splitImages(text).flatMap((p) => 'url' in p ? [p.url] : []))
  for (const url of urls) {
    const r = await mfetch(media(url, from))
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    text = text.replaceAll(url, (await uploadImage(await r.blob(), to)).url)
  }
  return text
}

// machine: where it runs; the current session's by default.
// title and prompt: filled in already (a link from another app, url.ts).
export function NewSession({ cwd: initial, machine: start = currentMachine(), group, title: initialTitle = '', prompt: initialPrompt = '', onClose }: { cwd: string; machine?: string; group?: string; title?: string; prompt?: string; onClose(): void }) {
  const agentBar = useSegCorners<HTMLDivElement>()
  // With something typed, Esc asks first.
  useEscape(() => { void (async () => {
    if (!typed || await confirmDialog({ title: 'Close this new session?', body: linked ? 'What you typed is not kept.' : 'What you typed is kept for the next new session.', action: 'Close', cancel: 'Keep editing' })) onClose()
  })() })
  const [machine, setMachine] = useState(start)
  const [cwd, setCwd] = useState(initial)
  // A link's own title and message (url.ts) come first, and don't touch the kept draft.
  const linked = !!(initialTitle || initialPrompt)
  const [restored] = useState(() => linked ? null : readDraft())
  const [title, setTitle] = useState(restored?.title ?? initialTitle)
  // The folder's workspace (the one with most of its sessions), else the workspace on view, until you
  // pick one. The + on a group starts in the group's workspace, the one on view.
  const start0 = newThingWs(group ? groupWsOf(start, group) : undefined)
  const [workspace, setWorkspace] = useState(() => (!group && folderWorkspace(start, initial)) || start0)
  const [wsPicked, setWsPicked] = useState(!!group)
  useEffect(() => { if (!wsPicked) setWorkspace(folderWorkspace(machine, cwd) || start0) }, [cwd, machine, wsPicked])
  // family: '' for the default, else an alias; version: '' for the version Claude Code picks, else a model ID.
  const [family, setFamily] = useState('')
  const [version, setVersion] = useState('')
  // The agent CLI it runs on, and the agent CLIs found on that machine (server/providers.ts).
  const [provider, setProvider] = useState<ProviderId>('claude')
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [effort, setEffort] = useState('')
  const claude = provider === 'claude'
  const info = providers.find((p) => p.id === provider)
  // What the default and each alias ran last time on that machine, to name its version.
  const [ran, setRan] = useState<Record<string, string>>({})
  // The versions of each family: the built-in ones until the server says, with the ones it found.
  const [versions, setVersions] = useState(VERSIONS)
  const [mode, setMode] = useState<PermissionMode>('auto')
  const [flags, setFlags] = useState<string[]>([])
  const [parentId, setParentId] = useState('')
  // The MCP servers it starts with; null: not changed, so the default of your settings.
  const [mcp, setMcp] = useState<string[] | null>(null)
  const mcpOff = state.machines[machine]?.settings.mcpStartOff !== false
  const [prompt, setPrompt] = useState(restored?.prompt ?? initialPrompt)
  const [images, setImages] = useState<ImageRef[]>([])
  const sent = useRef(false)
  // The machine that has the images in the message: the draft's, until they are copied to the one picked.
  const [imagesOn, setImagesOn] = useState(restored?.machine ?? start)
  const [copying, setCopying] = useState(false)
  useEffect(() => {
    if (imagesOn === machine) return
    let live = true
    setCopying(true)
    copyImages(prompt, imagesOn, machine).then((moved) => {
      if (!live) return
      // Only the links change: what you typed since stays.
      const was = splitImages(prompt), now = splitImages(moved)
      setPrompt((p) => was.reduce((t, x, i) => { const y = now[i]; return 'url' in x && 'url' in y ? t.replaceAll(x.url, y.url) : t }, p))
      setImagesOn(machine)
    }).catch(() => { if (live) setErr('The images in the message could not be copied to this machine. Remove them and add them again.') })
      .finally(() => { if (live) setCopying(false) })
    return () => { live = false; setCopying(false); setErr(null) }
  }, [machine])
  useEffect(() => { if (!linked && !sent.current) writeDraft({ title, prompt, machine: imagesOn }) }, [title, prompt, linked, imagesOn])
  // With something typed, a click outside doesn't close it: only Esc or Cancel do (and the draft stays).
  const typed = !!(prompt.trim() || title.trim() || images.length)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Whether the typed directory exists; if it doesn't, Create makes it first.
  const [missing, setMissing] = useState(false)
  const first = useRef<HTMLDivElement>(null)
  // Model, permissions, flags, MCP servers and parent: under "Advanced settings", above the first message, open or closed as you left it.
  const [advanced, setAdvanced] = useState(() => localStorage.getItem('codinger.newSession.advanced') === '1')
  const showAdvanced = (on: boolean) => { auto.current = false; setAdvanced(on); localStorage.setItem('codinger.newSession.advanced', on ? '1' : '0') }
  // Until you click or type in the dialog, "Advanced settings" closes when the dialog does not fit
  // the window. Your saved choice stays as it was.
  const auto = useRef(true)
  // The version an alias ran last time, else the newest one known.
  const picks = (alias: string) => {
    const got = ran[alias]
    return got?.includes('-') ? parseModel(got).version : alias ? versions[alias]?.[0]?.version : null
  }
  // The agent's models as families with versions (server/providers.ts); Claude's from the built-in
  // list too, for a machine whose server is older.
  const families: ModelFamily[] = info?.families ?? (claude ? FAMILIES.map((f) => ({ id: f, label: modelLabel(f), alias: true, versions: versions[f].map((v) => ({ id: v.id, label: v.version })) })) : [])
  const fam = families.find((f) => f.id === family)
  const versionsOf = (f: ModelFamily): ModelVersion[] => claude ? versions[f.id]?.map((v) => ({ id: v.id, label: v.version })) ?? f.versions : f.versions
  const ver = fam && version ? versionsOf(fam).find((v) => v.id === version) : fam ? versionsOf(fam)[0] : undefined
  // What it sends: nothing for the default; a version's id; for Latest, the alias, else the newest id.
  const model = !fam ? '' : version || (fam.alias ? fam.id : fam.versions[0]?.id ?? fam.id)
  // The model the default runs, to name it.
  const defaultVersion = families.flatMap((f) => f.versions).find((v) => v.id === info?.defaultModel)
  // With no default in its config and one model family (Antigravity), that family's newest version.
  const defaultLabel = claude ? (ran['']?.includes('-') ? modelLabel(ran['']) : '') : info?.defaultModel ? modelLabel(info.defaultModel)
    : families.length === 1 && families[0].versions[0] ? modelLabel(families[0].versions[0].id) : ''
  const latestLabel = !fam ? '' : claude ? picks(fam.id) ?? '' : fam.versions[0]?.label ?? ''
  // Thinking: the levels of the model it will run, else the agent's.
  const shown = ver ?? (!fam ? defaultVersion ?? (families.length === 1 ? families[0].versions[0] : undefined) : undefined)
  const efforts = shown?.efforts ?? info?.efforts ?? []
  const defaultEffort = info?.defaultEffort ?? shown?.defaultEffort ?? ''

  // What is set there, when it is closed.
  const parent = state.sessions.find((s) => s.id === parentId)
  const summary = [
    model && modelLabel(model),
    effort && `${effortLabel(effort)} thinking`,
    mode !== 'auto' && { default: 'Ask before tools', acceptEdits: 'Auto-accept edits', plan: 'Plan only', bypassPermissions: 'Bypass permissions' }[mode as string],
    flags.length && `${flags.length} ${flags.length === 1 ? 'flag' : 'flags'}`,
    mcp && `${mcp.length} MCP ${mcp.length === 1 ? 'server' : 'servers'}`,
    parent && `sub-task of ${parent.title}`,
  ].filter(Boolean).join(' · ')

  useEffect(() => {
    if (!cwd.trim()) { setMissing(false); return }
    let live = true
    const t = setTimeout(() => {
      void api<{ kind: 'dir' | 'file' | 'missing' }>(`/api/fs/stat?path=${encodeURIComponent(cwd)}`, 'GET', undefined, machine)
        .then((r) => { if (live) setMissing(r.kind === 'missing') }).catch(() => {})
    }, 200)
    return () => { live = false; clearTimeout(t) }
  }, [cwd, machine])

  useEffect(() => {
    let live = true
    void api<{ ran: Record<string, string>; versions: typeof VERSIONS }>('/api/models', 'GET', undefined, machine)
      .then((r) => { if (live && r.versions) { setRan(r.ran); setVersions(r.versions) } }).catch(() => {})
    return () => { live = false }
  }, [machine])
  useEffect(() => {
    let live = true
    setProvider('claude'); setProviders([])
    void api<ProviderInfo[]>('/api/providers', 'GET', undefined, machine)
      .then((r) => { if (live && Array.isArray(r)) setProviders(r) }).catch(() => {})
    return () => { live = false }
  }, [machine])
  const installed = providers.filter((p) => p.installed)

  // The dialog fits in the window: the first message gets shorter and scrolls inside, down to its
  // minimum height. Only below that does the backdrop scroll the whole dialog. A CSS clamp on the
  // dialog would clip the menus of the pickers, which go below their fields.
  // Cancel and Create stay at the bottom of the window (position: sticky); data-stuck gives them a
  // shadow while more of the dialog is below them.
  const form = useRef<HTMLFormElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const cap = useRef(Infinity)
  useLayoutEffect(() => {
    const f = form.current, back = f?.parentElement, ed = first.current?.querySelector<HTMLElement>('.ri-edit')
    if (!f || !back || !ed) return
    // The backdrop scrolls the dialog; on a narrow screen the dialog scrolls itself.
    const over = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1
    const stuck = () => {
      const b = bar.current
      if (!b) return
      const below = b.getBoundingClientRect().bottom < f.getBoundingClientRect().bottom - 1 || f.scrollTop + f.clientHeight < f.scrollHeight - 1
      if (below) b.dataset.stuck = ''; else delete b.dataset.stuck
    }
    // Its CSS max-height, read before fit sets one on the element.
    if (ed.style.maxHeight === '') cap.current = parseFloat(getComputedStyle(ed).maxHeight) || Infinity
    const fit = () => {
      const cs = getComputedStyle(back)
      const room = back.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
      // Its own height without the clamp: the content (scrollHeight) and its borders, at most the CSS max-height.
      const natural = Math.min(ed.scrollHeight + ed.offsetHeight - ed.clientHeight, cap.current)
      // The dialog must have no CSS max-height (.ns-modal on a phone): a clamped offsetHeight made
      // each pass set the box shorter than the last, and it never grew again.
      const fits = room - (f.offsetHeight - ed.offsetHeight)
      // Below its min-height (minRows), CSS keeps the min-height and the backdrop scrolls.
      ed.style.maxHeight = fits < natural ? `${Math.floor(fits)}px` : ''
      if (advanced && auto.current && (over(back) || over(f))) setAdvanced(false)
      stuck()
    }
    const ro = new ResizeObserver(fit)
    ro.observe(back)
    for (const c of f.children) ro.observe(c)
    // Capture: the scroll of the dialog itself does not bubble to the backdrop.
    back.addEventListener('scroll', stuck, { capture: true, passive: true })
    return () => { ro.disconnect(); back.removeEventListener('scroll', stuck, { capture: true }) }
  })

  // On a touch screen the backdrop covers only the part of the screen above the keyboard
  // (visualViewport), so the dialog gets shorter when the keyboard opens and taller when it closes.
  useEffect(() => {
    const back = form.current?.parentElement, vv = window.visualViewport
    if (!back || !vv || !matchMedia('(pointer: coarse)').matches) return
    const place = () => { back.style.top = `${vv.offsetTop}px`; back.style.height = `${vv.height}px`; back.style.bottom = 'auto' }
    // The browser does not know that Cancel and Create cover the end of the backdrop, so it can leave
    // the first message under them. It is the last field: scroll to the end to show all of it.
    let frame = 0
    const show = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { if (first.current?.contains(document.activeElement)) back.scrollTop = back.scrollHeight })
    }
    const resize = () => { place(); show() }
    place()
    show()
    vv.addEventListener('resize', resize)
    vv.addEventListener('scroll', place)
    back.addEventListener('focusin', show)
    // The agents can load after the field has focus, and the dialog grows. Not after a press outside
    // the field: Advanced settings must not scroll its own fields away.
    let away = false
    const press = (e: PointerEvent) => { away = !first.current?.contains(e.target as Node) }
    back.addEventListener('pointerdown', press)
    const ro = new ResizeObserver(() => { if (!away) show() })
    ro.observe(form.current!)
    return () => { ro.disconnect(); back.removeEventListener('pointerdown', press); cancelAnimationFrame(frame); vv.removeEventListener('resize', resize); vv.removeEventListener('scroll', place); back.removeEventListener('focusin', show) }
  }, [])


  const create = async () => {
    if (copying) return
    setBusy(true); setErr(null)
    try {
      const meta = await api<SessionMeta>('/api/sessions', 'POST', { cwd, title, ...(claude ? {} : { provider }), model: model || null, ...(effort ? { effort } : {}), permissionMode: mode, flags, parentId: parentId ? localId(parentId) : null, ...(mcp ? { mcp } : {}), group: machine === start && workspace === start0 ? group : undefined, workspace, mkdir: missing }, machine)
      const id = globalId(machine, meta.id)
      if (prompt.trim() || images.length) await api(`/api/sessions/${id}/send`, 'POST', { parts: [{ kind: 'text', text: prompt, images }] })
      else setComposer(id, { text: '' })
      sent.current = true
      if (!linked) writeDraft(null)
      select(id)
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      state.error = null
    } finally { setBusy(false) }
  }

  return (
    <div className="modal-back top scroll ns-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !typed) onClose() }}>
      <form ref={form} className="modal wide ns-modal" onSubmit={(e) => { e.preventDefault(); void create() }}
        onPointerDownCapture={() => { auto.current = false }} onKeyDownCapture={() => { auto.current = false }}>
        <h2>New session</h2>
        {machineList().length > 1 && (
          <label>Machine
            <Select value={machine} onChange={(v) => { setMachine(v); setCwd(''); setParentId(''); setMcp(null); setImages([]) }}
              options={machineList().map((m) => ({ value: m.name, label: m.name === LOCAL ? `This machine${state.self ? ` (${state.self})` : ''}` : m.name }))} />
          </label>
        )}
        {/* With a folder given (the + on a project), start in the first message: focus on the folder would open its menu. */}
        <div className="field">Directory
          <DirPicker value={cwd} onChange={setCwd} onPick={() => focusField(first.current?.querySelector<HTMLElement>('[contenteditable]'))} autoFocus={!initial} machine={machine} />
        </div>
        <label>Title <input value={title} placeholder="Defaults to the folder name" onChange={(e) => setTitle(e.target.value)} /></label>
        {/* Workspace and agent in one row: the workspace takes the space that the agent bar leaves. */}
        {(workspaces().length > 1 || installed.length > 1) && <div className="ns-pair">
        {workspaces().length > 1 && (
          <div className="field">Workspace
            <WorkspaceField value={workspace} onChange={(w) => { setWorkspace(w); setWsPicked(true) }} />
          </div>
        )}
        {installed.length > 1 && (
          <div className="field">Agent
            <div className="seg wrap agent-pick" ref={agentBar} role="radiogroup" data-pid="new-session-agent">
              {installed.map((p) => {
                const n = PROVIDER_NAMES[p.id], twin = installed.some((q) => q.id !== p.id && PROVIDER_NAMES[q.id].name === n.name)
                return <button key={p.id} type="button" role="radio" aria-checked={provider === p.id} className={provider === p.id ? 'on' : undefined} disabled={!p.runs}
                  onClick={() => { setProvider(p.id); setFamily(''); setVersion(''); setEffort('') }}>
                  <AgentLogo id={p.id} />{n.name}{twin && <span className="muted"> ({n.cli})</span>}
                </button>
              })}
            </div>
            {/* Only a problem shows here: the agent's CLI is not signed in. */}
            {info?.login === false && <span className="muted agent-via">
              {PROVIDER_NAMES[info.id].cli} is not signed in: run it once in a terminal to sign in.
            </span>}
          </div>
        )}
        </div>}
        <button type="button" className="adv-toggle" aria-expanded={advanced} onClick={() => showAdvanced(!advanced)}>
          <span className="adv-label"><ChevronIcon size={12} className={advanced ? 'open' : undefined} />Advanced settings{!advanced && summary && <span className="muted"> · {summary}</span>}</span>
        </button>
        {advanced && <>
          {/* The same menus for every agent in one row: model, version, thinking, permissions. */}
          <div className="two three">
            <label>Model
              <Select value={family} pid="new-session-model" onChange={(v) => { setFamily(v); setVersion(''); setEffort('') }}
                options={[{ value: '', label: `Default${defaultLabel ? ` (${defaultLabel})` : ''}` }, ...families.map((f) => ({ value: f.id, label: f.label }))]} />
            </label>
            {fam && versionsOf(fam).length > 1 && <label>Version
              <Select value={version} pid="new-session-version" onChange={(v) => { setVersion(v); setEffort('') }}
                options={[{ value: '', label: `Latest${latestLabel ? ` (${latestLabel})` : ''}` }, ...versionsOf(fam).map((v) => ({ value: v.id, label: v.label }))]} />
            </label>}
            {efforts.length > 0 && <label>Thinking
              <Select value={effort} pid="new-session-effort" onChange={setEffort}
                options={[{ value: '', label: `Default${defaultEffort ? ` (${effortLabel(defaultEffort)})` : ''}` }, ...efforts.map((x) => ({ value: x, label: effortLabel(x) }))]} />
            </label>}
            <label>Permissions
              <Select<PermissionMode> value={mode} onChange={setMode} options={[{ value: 'auto', label: 'Auto mode' }, { value: 'default', label: 'Ask before tools' },
                { value: 'acceptEdits', label: 'Auto-accept edits' }, { value: 'plan', label: 'Plan only' }, { value: 'bypassPermissions', label: 'Bypass permissions' }]} />
            </label>
          </div>
          {claude && <div className="two top">
          <div className="field">Claude Code flags
            <FlagPicker value={flags} onChange={setFlags} />
          </div>
          <div className="field">MCP servers
            <McpPicker cwd={cwd} machine={machine} value={mcp} onChange={setMcp} startOff={mcpOff} always={state.machines[machine]?.settings.mcpAlways} />
          </div></div>}
          <div className="field">Sub-task of
            <SessionPicker sessions={state.sessions.filter((s) => s.kind === 'worker' && !s.archived && machineOf(s.id) === machine)} value={parentId} onChange={setParentId} placeholder="None. Type to search sessions" />
          </div>
        </>}
        <div className="field" ref={first}><span>First message (optional){restored && (prompt || title) && <> · <span className="muted">your unsent draft</span> <button type="button" className="link" onClick={() => { setPrompt(''); setTitle(''); setImages([]) }}>Clear</button></>}</span>
          <RichInput key={imagesOn} value={prompt} onChange={setPrompt} images={images} onImages={setImages} onSubmit={() => void create()} minRows={4} machine={machine} autoFocus={!!initial} uploadDir={cwd} />
        </div>
        {err && <div className="notice error">{err}</div>}
        <div className="modal-actions ns-actions" ref={bar}>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || copying || !cwd.trim()}>{busy ? 'Starting…' : missing ? 'Create directory and start' : 'Create'}</button>
        </div>
      </form>
    </div>
  )
}

