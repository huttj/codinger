// Find the agent CLIs on this machine: where each one is, its version, whether it is signed
// in, and its models. The New Session dialog and spawn_session offer the ones found.
// Nothing here starts a session or changes a CLI's config; it only reads.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FAMILIES, mergeVersions, modelLabel } from '../shared/models.ts'
import { PROVIDER_NAMES, PROVIDERS, type ModelFamily, type ModelVersion, type ProviderId, type ProviderInfo, type ProviderModel } from '../shared/providers.ts'
import { CLAUDE, childEnv } from './auth.ts'
import { DATA, foundModels } from './store.ts'

const WIN = process.platform === 'win32'
const HOME = os.homedir()
// A found list is good for this long; the dialog asks again after it.
const FRESH_MS = 60_000

// Where npm, Homebrew, Bun, Volta, nvm and the installers put CLIs, besides PATH: a server
// started from a GUI or a launch agent can have a short PATH.
function searchDirs(): string[] {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const more = [
    path.join(HOME, '.local/bin'), path.join(HOME, '.npm-global/bin'), path.join(HOME, '.bun/bin'),
    path.join(HOME, '.volta/bin'), path.join(HOME, 'Library/pnpm'), path.join(HOME, '.local/share/pnpm'),
    '/opt/homebrew/bin', '/usr/local/bin',
  ]
  try {
    const nvm = path.join(HOME, '.nvm/versions/node')
    for (const v of fs.readdirSync(nvm)) more.push(path.join(nvm, v, 'bin'))
  } catch { /* no nvm */ }
  if (WIN && process.env.APPDATA) more.push(path.join(process.env.APPDATA, 'npm'))
  return [...new Set([...dirs, ...more])]
}

// Binaries some apps carry inside them, for a CLI that is not on PATH.
const BUNDLED: Partial<Record<ProviderId, string[]>> = {
  codex: [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    path.join(HOME, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'),
  ],
}

function executable(file: string): boolean {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
}

// The path of a CLI: CODINGER_<ID> if set, else the first match on PATH or in the usual places,
// else a copy inside an app.
export function findBin(id: ProviderId): string | null {
  const set = id === 'claude' ? CLAUDE : process.env[`CODINGER_${id.toUpperCase()}`]
  if (set && path.isAbsolute(set)) return executable(set) ? set : null
  const name = set || PROVIDER_NAMES[id].bin
  const names = WIN ? [`${name}.cmd`, `${name}.exe`, name] : [name]
  for (const dir of searchDirs()) for (const n of names) { const f = path.join(dir, n); if (executable(f)) return f }
  return BUNDLED[id]?.find(executable) ?? null
}

function run(bin: string, args: string[], timeout = 15_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { env: childEnv(), timeout, windowsHide: true, shell: WIN && /\.cmd$/i.test(bin) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
      resolve({ code, out: `${stdout ?? ''}\n${stderr ?? ''}`.trim() })
    })
  })
}

const versionIn = (out: string) => /\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?/.exec(out)?.[0]

// JSON, with whole-line // comments allowed (Copilot CLI's config.json has them).
function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '')) } catch { return undefined }
}

// ---- each CLI --------------------------------------------------------------

type Found = Pick<ProviderInfo, 'login' | 'account' | 'models' | 'defaultModel' | 'families' | 'efforts' | 'defaultEffort'>

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const cap = (w: string) => w.replace(/(^|[\s-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase())
const num = (v: string) => v.split('.').map(Number)
const newer = (a: string, b: string) => { const [x, y] = [num(a), num(b)]; return y[0] - x[0] || (y[1] ?? 0) - (x[1] ?? 0) }

// Models as families with versions, newest version first; families in the order first seen.
function group(list: { family: string; familyLabel: string; version: ModelVersion }[]): ModelFamily[] {
  const out = new Map<string, ModelFamily>()
  for (const { family, familyLabel, version } of list) {
    const f = out.get(family) ?? { id: family, label: familyLabel, versions: [] }
    if (!f.versions.some((x) => x.id === version.id)) f.versions.push(version)
    out.set(family, f)
  }
  for (const f of out.values()) f.versions.sort((a, b) => newer(a.label, b.label))
  return [...out.values()]
}

async function claude(bin: string): Promise<Found> {
  const { out } = await run(bin, ['auth', 'status'])
  let login: boolean | null = null, account: string | undefined
  try {
    const s = JSON.parse(out)
    login = s.loggedIn !== false
    account = s.subscriptionType ? `Claude ${String(s.subscriptionType)[0].toUpperCase()}${String(s.subscriptionType).slice(1)}` : s.authMethod
  } catch { /* an older claude: unknown */ }
  // A family's id is Claude Code's alias for its newest version.
  const versions = mergeVersions(foundModels().ids)
  const families = FAMILIES.map((f) => ({ id: f, label: modelLabel(f), alias: true, versions: versions[f].map((v) => ({ id: v.id, label: v.version })) }))
  return { login, account, models: FAMILIES.map((f) => ({ id: f, label: modelLabel(f) })), families, efforts: EFFORTS }
}

const codexHome = () => process.env.CODEX_HOME || path.join(HOME, '.codex')

async function codex(bin: string): Promise<Found> {
  const { code, out } = await run(bin, ['login', 'status'])
  const login = /logged in/i.test(out) && !/not logged in/i.test(out) ? true : code !== 0 || /not logged in/i.test(out) ? false : null
  const account = /using (.+)$/im.exec(out)?.[1]?.trim()
  // The model list Codex keeps from its last fetch: the ones it lists, in its order.
  const cache = readJson(path.join(codexHome(), 'models_cache.json'))
  const models: ProviderModel[] = (Array.isArray(cache?.models) ? cache.models : [])
    .filter((m: any) => m?.slug && m.visibility !== 'hide')
    .sort((a: any, b: any) => (a.priority ?? 99) - (b.priority ?? 99))
    .map((m: any) => ({ id: String(m.slug), label: String(m.display_name ?? m.slug), ...(m.context_window ? { context: Number(m.context_window) } : {}) }))
  let defaultModel: string | undefined, defaultEffort: string | undefined
  try {
    const toml = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8')
    defaultModel = /^model\s*=\s*"([^"]+)"/m.exec(toml)?.[1]
    defaultEffort = /^model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(toml)?.[1]
  } catch { /* no config */ }
  // gpt-6.2-sol: the family Sol, version 6.2; each with the thinking levels it takes.
  const families = group((Array.isArray(cache?.models) ? cache.models : []).filter((m: any) => m?.slug && m.visibility !== 'hide').flatMap((m: any) => {
    const x = /^gpt-(\d+(?:\.\d+)?)-([a-z][\w-]*)$/i.exec(m.slug)
    if (!x) return []
    const efforts = (m.supported_reasoning_levels ?? []).map((l: any) => typeof l === 'string' ? l : l?.effort).filter(Boolean)
    return [{ family: x[2], familyLabel: cap(x[2]), version: {
      id: String(m.slug), label: x[1],
      ...(efforts.length ? { efforts } : {}), ...(m.default_reasoning_level ? { defaultEffort: String(m.default_reasoning_level) } : {}),
      ...(m.context_window ? { context: Number(m.context_window) } : {}),
    } }]
  }))
  return { login, account, models, defaultModel, families, defaultEffort }
}

// Gemini CLI signs in with Google (a token file), an API key, or Vertex AI.
async function gemini(): Promise<Found> {
  const dir = path.join(HOME, '.gemini')
  const settings = readJson(path.join(dir, 'settings.json'))
  const type = settings?.security?.auth?.selectedType ?? settings?.selectedAuthType
  const env = process.env
  const login = fs.existsSync(path.join(dir, 'oauth_creds.json')) || !!env.GEMINI_API_KEY || !!env.GOOGLE_API_KEY || !!env.GOOGLE_GENAI_USE_VERTEXAI ? true
    : type ? null : false
  const account = fs.existsSync(path.join(dir, 'oauth_creds.json')) ? 'Google account' : env.GEMINI_API_KEY || env.GOOGLE_API_KEY ? 'API key' : env.GOOGLE_GENAI_USE_VERTEXAI ? 'Vertex AI' : type
  const defaultModel = typeof settings?.model?.name === 'string' ? settings.model.name : typeof settings?.model === 'string' ? settings.model : undefined
  // Its model names stand for the newest of each: auto, pro, flash, flash-lite.
  const families = GEMINI_MODELS.map((m) => ({ id: m.id, label: m.label, alias: true, versions: [] }))
  return { login, account, models: GEMINI_MODELS, defaultModel, families }
}

// Gemini CLI has no command that lists its models.
const GEMINI_MODELS: ProviderModel[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'pro', label: 'Pro' },
  { id: 'flash', label: 'Flash' },
  { id: 'flash-lite', label: 'Flash Lite' },
]

// Antigravity CLI keeps its Google sign-in in the keychain, so only an API key setup can be
// read; `agy models` lists the models it can run (it fails when not signed in).
async function antigravity(bin: string): Promise<Found> {
  const settings = readJson(path.join(HOME, '.gemini/antigravity-cli/settings.json'))
  const key = settings?.modelProvider === 'gemini' && !!process.env.GEMINI_API_KEY
  const { code, out } = await run(bin, ['models'])
  // One model a line: its ID, a tab, its name.
  const models: ProviderModel[] = code ? [] : out.split('\n').map((l) => /^([a-z0-9][\w.-]*)\t+(.+)$/i.exec(l.trim())).filter((x) => !!x)
    .map((x) => ({ id: x![1], label: x![2].trim() }))
  const login = key || models.length ? true : /auth|sign.?in|log.?in/i.test(out) ? false : null
  // gemini-4-hydrogen-high: the family Hydrogen, version 4, thinking high. Its ACP server sets the
  // thinking apart (thought_level), so a version's id is the model without the level.
  const LEVEL = /-(low|medium|high|xhigh|max)$/
  const efforts = new Map<string, string[]>()
  for (const m of models) { const l = LEVEL.exec(m.id); if (l) { const base = m.id.slice(0, l.index); efforts.set(base, [...efforts.get(base) ?? [], l[1]]) } }
  const families = group([...efforts.keys()].flatMap((base) => {
    const x = /^gemini-(\d+(?:\.\d+)?)-([a-z][\w-]*)$/i.exec(base)
    if (!x) return []
    const have = efforts.get(base)!
    return [{ family: x[2], familyLabel: cap(x[2].replace(/-/g, ' ')), version: { id: base, label: x[1], efforts: EFFORTS.filter((e) => have.includes(e)), ...(have.includes('high') ? { defaultEffort: 'high' } : {}) } }]
  }))
  return { login, account: key ? 'API key' : login ? 'Google account' : undefined, models: [...new Map(models.map((m) => [m.id, m])).values()], families }
}

// Copilot CLI keeps its sign-in in the keychain; its config file names the users signed in.
async function copilot(bin: string): Promise<Found> {
  const dir = process.env.COPILOT_HOME || path.join(HOME, '.copilot')
  const config = readJson(path.join(dir, 'config.json'))
  const users = Array.isArray(config?.logged_in_users) ? config.logged_in_users : []
  const env = process.env
  const token = env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN
  // It can also sign in through the GitHub CLI or the keychain, which Codinger does not read: unknown, not false.
  const login = users.length || config?.last_logged_in_user ? true : null
  const account = users.length || config?.last_logged_in_user ? 'GitHub' : token ? 'GitHub token' : undefined
  // `copilot --help` names the models --model takes.
  const { out } = await run(bin, ['--help'])
  const choices = /--model[^\n]*\n?[^\n]*\(choices:([^)]*)\)/.exec(out)?.[1] ?? ''
  const models = [...choices.matchAll(/"([^"]+)"/g)].map((m) => ({ id: m[1], label: m[1] }))
  const defaultModel = typeof config?.model === 'string' ? config.model : undefined
  // Copilot names no models here (its plan picks them: Auto), but takes --reasoning-effort.
  const families = [{ id: 'auto', label: 'Auto', alias: true, versions: [] }, ...models.map((m) => ({ id: m.id, label: m.label, alias: true, versions: [] }))]
  return { login, account, models, defaultModel, families, efforts: ['minimal', ...EFFORTS] }
}

// Which CLIs Codinger can start sessions on now: each has a driver (server/codex.ts, server/acp.ts).
const RUNS: Record<ProviderId, boolean> = { claude: true, codex: true, antigravity: true, gemini: true, copilot: true }

async function detect(id: ProviderId): Promise<ProviderInfo> {
  const bin = findBin(id)
  if (!bin) return { id, installed: false, login: null, models: [], runs: false }
  try {
    const [v, found] = await Promise.all([
      run(bin, ['--version']),
      id === 'claude' ? claude(bin) : id === 'codex' ? codex(bin) : id === 'antigravity' ? antigravity(bin) : id === 'gemini' ? gemini() : copilot(bin),
    ])
    return { id, installed: true, path: bin, version: versionIn(v.out), ...found, runs: RUNS[id] }
  } catch (e) {
    return { id, installed: true, path: bin, login: null, models: [], runs: RUNS[id], error: (e as Error).message }
  }
}

let last: { at: number; list: ProviderInfo[] } | null = null
let busy: Promise<ProviderInfo[]> | null = null

// The agent CLIs on this machine, found again when the last look is more than a minute old
// (or when asked: a new CLI was just installed).
export function providers(fresh = false): Promise<ProviderInfo[]> {
  if (!fresh && last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.list)
  busy ??= Promise.all(PROVIDERS.map(detect)).then((list) => {
    last = { at: Date.now(), list }
    busy = null
    return list
  })
  return busy
}

// The last list found, without a new look: for code that cannot wait (a tool description).
export const knownProviders = (): ProviderInfo[] => last?.list ?? []
// The installed Claude Code's version, from the last look.
export const claudeVersion = (): string | undefined => knownProviders().find((p) => p.id === 'claude')?.version

// Logos you add yourself, in place of Codinger's own marks: ~/.codinger/agent-logos/<name>.svg
// (or .png, .jpg, .webp), where <name> is an agent's id or its name: claude, chatgpt or codex,
// gemini (both Gemini CLIs) or antigravity, copilot. As data URLs by agent id; the page shows
// them in <img>, so an SVG's scripts never run.
const LOGOS = path.join(DATA, 'agent-logos')
const LOGO_TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const LOGO_NAMES: Record<string, ProviderId[]> = { claude: ['claude'], chatgpt: ['codex'], codex: ['codex'], gemini: ['gemini', 'antigravity'], antigravity: ['antigravity'], copilot: ['copilot'] }

// Delete the logo files (only names and types customLogos reads); returns how many went.
export function removeLogos(): number {
  let n = 0
  try {
    for (const f of fs.readdirSync(LOGOS)) {
      const { name, ext } = path.parse(f)
      if (!LOGO_TYPES[ext.toLowerCase()] || !LOGO_NAMES[name.toLowerCase()]) continue
      fs.rmSync(path.join(LOGOS, f), { force: true })
      n++
    }
  } catch { /* no folder */ }
  return n
}

// mono: the agents whose logo has no colour but black (an SVG): the page draws those in the
// text colour even in colour mode, so they show on a dark background.
export function customLogos(): { logos: Partial<Record<ProviderId, string>>; mono: ProviderId[] } {
  const out: Partial<Record<ProviderId, string>> = {}
  const mono = new Set<ProviderId>()
  let files: string[] = []
  try { files = fs.readdirSync(LOGOS) } catch { return { logos: out, mono: [] } }
  // The more exact name wins: antigravity.svg over gemini.svg for Antigravity.
  for (const f of files.sort((a, b) => (LOGO_NAMES[path.parse(b).name.toLowerCase()]?.length ?? 0) - (LOGO_NAMES[path.parse(a).name.toLowerCase()]?.length ?? 0))) {
    const { name, ext } = path.parse(f)
    const type = LOGO_TYPES[ext.toLowerCase()], ids = LOGO_NAMES[name.toLowerCase()]
    if (!type || !ids) continue
    try {
      const file = path.join(LOGOS, f)
      if (fs.statSync(file).size > 256_000) continue
      const data = fs.readFileSync(file)
      const url = `data:${type};base64,${data.toString('base64')}`
      const black = type === 'image/svg+xml' && onlyBlack(data.toString('utf8'))
      for (const id of ids) { out[id] = url; if (black) mono.add(id); else mono.delete(id) }
    } catch { /* unreadable: skip */ }
  }
  return { logos: out, mono: [...mono] }
}

// An SVG drawn only in black (or with no colour, which is black): no gradient, no image, and
// every fill, stroke and stop colour is black, none or currentColor.
function onlyBlack(svg: string): boolean {
  if (/<(linearGradient|radialGradient|image|pattern)\b/i.test(svg)) return false
  const colors = [...svg.matchAll(/(?:fill|stroke|stop-color|color)\s*[=:]\s*["']?\s*([^"';\s>]+)/gi)].map((m) => m[1].toLowerCase())
  return colors.every((c) => ['none', 'currentcolor', 'black', '#000', '#000000', 'transparent', 'inherit'].includes(c))
}
