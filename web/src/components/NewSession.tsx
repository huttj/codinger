import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEscape } from '../escape.ts'
import type { ImageRef, PermissionMode, SessionMeta } from '../../../shared/types.ts'
import { api, currentMachine, currentWorkspace, folderWorkspace, globalId, localId, LOCAL, machineList, machineOf, select, setComposer, state, workspaces } from '../store.ts'
import { DirPicker } from './DirPicker.tsx'
import { FlagPicker } from './FlagPicker.tsx'
import { McpPicker } from './McpDialog.tsx'
import { SessionPicker } from './SessionPicker.tsx'
import { focusField, RichInput } from './Inputs.tsx'
import { ChevronIcon } from './Icons.tsx'
import { WorkspaceField } from './Workspaces.tsx'
import { FAMILIES, modelLabel, parseModel, VERSIONS } from '../../../shared/models.ts'
import { effortLabel, PROVIDER_NAMES, type ModelFamily, type ModelVersion, type ProviderId, type ProviderInfo } from '../../../shared/providers.ts'
import { AgentLogo } from './AgentLogos.tsx'

// machine: where it runs; the current session's by default.
// title and prompt: filled in already (a link from another app, url.ts).
export function NewSession({ cwd: initial, machine: start = currentMachine(), group, title: initialTitle = '', prompt: initialPrompt = '', onClose }: { cwd: string; machine?: string; group?: string; title?: string; prompt?: string; onClose(): void }) {
  useEscape(onClose)
  const [machine, setMachine] = useState(start)
  const [cwd, setCwd] = useState(initial)
  const [title, setTitle] = useState(initialTitle)
  // The folder's workspace (the one with most of its sessions), else the workspace on view, until you
  // pick one. The + on a group starts in the group's workspace, the one on view.
  const start0 = currentWorkspace().id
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
  const [prompt, setPrompt] = useState(initialPrompt)
  const [images, setImages] = useState<ImageRef[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Whether the typed directory exists; if it doesn't, Create makes it first.
  const [missing, setMissing] = useState(false)
  const first = useRef<HTMLDivElement>(null)
  // Model, permissions, flags, MCP servers and parent: under "Advanced settings", above the first message, open or closed as you left it.
  const [advanced, setAdvanced] = useState(() => localStorage.getItem('codinger.newSession.advanced') === '1')
  const showAdvanced = (on: boolean) => { setAdvanced(on); localStorage.setItem('codinger.newSession.advanced', on ? '1' : '0') }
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
  const form = useRef<HTMLFormElement>(null)
  const cap = useRef(Infinity)
  useLayoutEffect(() => {
    const f = form.current, back = f?.parentElement, ed = first.current?.querySelector<HTMLElement>('.ri-edit')
    if (!f || !back || !ed) return
    // Its CSS max-height, read before fit sets one on the element.
    if (ed.style.maxHeight === '') cap.current = parseFloat(getComputedStyle(ed).maxHeight) || Infinity
    const fit = () => {
      const cs = getComputedStyle(back)
      const room = back.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
      // Its own height without the clamp: the content (scrollHeight) and its borders, at most the CSS max-height.
      const natural = Math.min(ed.scrollHeight + ed.offsetHeight - ed.clientHeight, cap.current)
      const fits = room - (f.offsetHeight - ed.offsetHeight)
      // Below its min-height (minRows), CSS keeps the min-height and the backdrop scrolls.
      ed.style.maxHeight = fits < natural ? `${Math.floor(fits)}px` : ''
    }
    const ro = new ResizeObserver(fit)
    ro.observe(back)
    for (const c of f.children) ro.observe(c)
    return () => ro.disconnect()
  })


  const create = async () => {
    setBusy(true); setErr(null)
    try {
      const meta = await api<SessionMeta>('/api/sessions', 'POST', { cwd, title, ...(claude ? {} : { provider }), model: model || null, ...(effort ? { effort } : {}), permissionMode: mode, flags, parentId: parentId ? localId(parentId) : null, ...(mcp ? { mcp } : {}), group: machine === start && workspace === start0 ? group : undefined, workspace, mkdir: missing }, machine)
      const id = globalId(machine, meta.id)
      if (prompt.trim() || images.length) await api(`/api/sessions/${id}/send`, 'POST', { parts: [{ kind: 'text', text: prompt, images }] })
      else setComposer(id, { text: '' })
      select(id)
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      state.error = null
    } finally { setBusy(false) }
  }

  return (
    <div className="modal-back top scroll" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <form ref={form} className="modal wide" onSubmit={(e) => { e.preventDefault(); void create() }}>
        <h2>New session</h2>
        {machineList().length > 1 && (
          <label>Machine
            <select value={machine} onChange={(e) => { setMachine(e.target.value); setCwd(''); setParentId(''); setMcp(null); setImages([]) }}>
              {machineList().map((m) => <option key={m.name} value={m.name}>{m.name === LOCAL ? `This machine${state.self ? ` (${state.self})` : ''}` : m.name}</option>)}
            </select>
          </label>
        )}
        {/* With a folder given (the + on a project), start in the first message: focus on the folder would open its menu. */}
        <div className="field">Directory
          <DirPicker value={cwd} onChange={setCwd} onPick={() => focusField(first.current?.querySelector<HTMLElement>('[contenteditable]'))} autoFocus={!initial} machine={machine} />
        </div>
        <label>Title <input value={title} placeholder="Defaults to the folder name" onChange={(e) => setTitle(e.target.value)} /></label>
        {installed.length > 1 && (
          <div className="field">Agent
            <div className="seg wrap agent-pick" role="radiogroup" data-pid="new-session-agent">
              {installed.map((p) => {
                const n = PROVIDER_NAMES[p.id], twin = installed.some((q) => q.id !== p.id && PROVIDER_NAMES[q.id].name === n.name)
                return <button key={p.id} type="button" role="radio" aria-checked={provider === p.id} className={provider === p.id ? 'on' : undefined} disabled={!p.runs}
                  onClick={() => { setProvider(p.id); setFamily(''); setVersion(''); setEffort('') }}>
                  <AgentLogo id={p.id} />{n.name}{twin && <span className="muted"> ({n.cli})</span>}
                </button>
              })}
            </div>
            {info && <span className="muted agent-via">
              Runs through {PROVIDER_NAMES[info.id].cli}{info.login === false ? ', which is not signed in: run it once in a terminal to sign in' : info.account ? ` on your ${info.account} sign-in` : ''}.
            </span>}
          </div>
        )}
        {workspaces().length > 1 && (
          <div className="field">Workspace
            <WorkspaceField value={workspace} onChange={(w) => { setWorkspace(w); setWsPicked(true) }} />
          </div>
        )}
        <button type="button" className="adv-toggle" aria-expanded={advanced} onClick={() => showAdvanced(!advanced)}>
          <span className="adv-label"><ChevronIcon size={12} className={advanced ? 'open' : undefined} />Advanced settings{!advanced && summary && <span className="muted"> · {summary}</span>}</span>
        </button>
        {advanced && <>
          {/* The same three menus for every agent: model, version, thinking. */}
          <div className={fam && versionsOf(fam).length > 1 ? 'two three' : 'two'}>
            <label>Model
              <select value={family} data-pid="new-session-model" onChange={(e) => { setFamily(e.target.value); setVersion(''); setEffort('') }}>
                <option value="">Default{defaultLabel ? ` (${defaultLabel})` : ''}</option>
                {families.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
            {fam && versionsOf(fam).length > 1 && <label>Version
              <select value={version} data-pid="new-session-version" onChange={(e) => { setVersion(e.target.value); setEffort('') }}>
                <option value="">Latest{latestLabel ? ` (${latestLabel})` : ''}</option>
                {versionsOf(fam).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </label>}
            {efforts.length > 0 && <label>Thinking
              <select value={effort} data-pid="new-session-effort" onChange={(e) => setEffort(e.target.value)}>
                <option value="">Default{defaultEffort ? ` (${effortLabel(defaultEffort)})` : ''}</option>
                {efforts.map((x) => <option key={x} value={x}>{effortLabel(x)}</option>)}
              </select>
            </label>}
          </div>
          <div className="two">
            <label>Permissions
              <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
                <option value="auto">Auto mode</option><option value="default">Ask before tools</option><option value="acceptEdits">Auto-accept edits</option><option value="plan">Plan only</option><option value="bypassPermissions">Bypass permissions</option>
              </select>
            </label>
          </div>
          {claude && <>
          <div className="field">Claude Code flags
            <FlagPicker value={flags} onChange={setFlags} />
          </div>
          <div className="field">MCP servers
            <McpPicker cwd={cwd} machine={machine} value={mcp} onChange={setMcp} startOff={mcpOff} always={state.machines[machine]?.settings.mcpAlways} />
          </div></>}
          <div className="field">Sub-task of
            <SessionPicker sessions={state.sessions.filter((s) => s.kind === 'worker' && !s.archived && machineOf(s.id) === machine)} value={parentId} onChange={setParentId} placeholder="None. Type to search sessions" />
          </div>
        </>}
        <div className="field" ref={first}>First message (optional)
          <RichInput value={prompt} onChange={setPrompt} images={images} onImages={setImages} onSubmit={() => void create()} minRows={4} machine={machine} autoFocus={!!initial} uploadDir={cwd} />
        </div>
        {err && <div className="notice error">{err}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !cwd.trim()}>{busy ? 'Starting…' : missing ? 'Create directory and start' : 'Create'}</button>
        </div>
      </form>
    </div>
  )
}

