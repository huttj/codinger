// The agent CLIs a session can run on. Claude Code is the first and the default; the
// others are found on the machine at start (server/providers.ts). A session keeps the
// one it started with: its conversation is in that CLI's own history.

export const PROVIDERS = ['claude', 'codex', 'antigravity', 'gemini', 'copilot'] as const
export type ProviderId = typeof PROVIDERS[number]

// name: what the user knows it by (the service whose plan pays for it); cli: the agent CLI
// Codinger runs for it. Two can share a name (Gemini): then the picker adds the CLI.
export const PROVIDER_NAMES: Record<ProviderId, { name: string; cli: string; maker: string; bin: string; install: string }> = {
  claude: { name: 'Claude', cli: 'Claude Code', maker: 'Anthropic', bin: 'claude', install: 'npm install -g @anthropic-ai/claude-code' },
  codex: { name: 'ChatGPT', cli: 'Codex', maker: 'OpenAI', bin: 'codex', install: 'npm install -g @openai/codex' },
  // Google AI Pro and Ultra plans run Gemini through the Antigravity CLI since June 2026;
  // Gemini CLI is for Code Assist (enterprise) accounts and API keys.
  antigravity: { name: 'Gemini', cli: 'Antigravity CLI', maker: 'Google', bin: 'agy', install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
  gemini: { name: 'Gemini', cli: 'Gemini CLI', maker: 'Google', bin: 'gemini', install: 'npm install -g @google/gemini-cli' },
  copilot: { name: 'Copilot', cli: 'Copilot CLI', maker: 'GitHub', bin: 'copilot', install: 'npm install -g @github/copilot' },
}

// Where you let another program connect to the Chrome that runs (Chrome 144 or later).
export const CHROME_SETTING = 'chrome://inspect/#remote-debugging'
// Work in the user's own Chrome, named after the agent (server/chrome.ts): Claude in Chrome, Gemini in Chrome.
export const chromeName = (id: ProviderId) => `${PROVIDER_NAMES[id].name} in Chrome`

export type ProviderModel = { id: string; label: string; context?: number }

// The New Session dialog's three menus, the same for every agent: a model (a family: Opus,
// Sol, Hydrogen), its version (the newest first; the id is what the CLI takes), and how hard it
// thinks. A family's id is what the CLI takes for "its newest version" when it has such an
// alias (Claude Code's opus); else the dialog sends the newest version's id.
export type ModelVersion = { id: string; label: string; efforts?: string[]; defaultEffort?: string; context?: number }
export type ModelFamily = { id: string; label: string; alias?: boolean; versions: ModelVersion[] }

// What Codinger found of one agent CLI on a machine.
// login: true or false when Codinger could tell, null when it could not; account: how it is
// signed in ("ChatGPT", "API key"). runs: Codinger can start sessions on it (a driver exists).
// defaultModel: the model the CLI runs when the session names none, if its config says.
export type ProviderInfo = {
  id: ProviderId
  installed: boolean
  path?: string
  version?: string
  login: boolean | null
  account?: string
  models: ProviderModel[]
  defaultModel?: string
  families?: ModelFamily[]
  efforts?: string[]           // the thinking levels, when they are the same for every model
  defaultEffort?: string       // the CLI's own, when its config says
  runs: boolean
  error?: string
}

export const providerOf = (m: { provider?: ProviderId }): ProviderId => m.provider ?? 'claude'

// The agents whose thinking level can change in a running session: Codex takes one with each
// turn, Antigravity has a thought_level option. Claude Code and Copilot CLI take it only at start.
export const LIVE_EFFORT: ProviderId[] = ['codex', 'antigravity']

// A thinking level as menus show it.
export const effortLabel = (e: string) => ({ xhigh: 'Extra high' } as Record<string, string>)[e] ?? e[0].toUpperCase() + e.slice(1)

// The thinking levels of the model a session runs, and the level its CLI uses by default.
export function effortsFor(info: ProviderInfo | undefined, model: string | null | undefined): { levels: string[]; fallback?: string } {
  if (!info) return { levels: [] }
  const fams = info.families ?? []
  const all = fams.flatMap((f) => f.versions)
  const v = all.find((x) => x.id === model) ?? fams.find((f) => f.id === model)?.versions[0]
    ?? all.find((x) => x.id === info.defaultModel) ?? (fams.length === 1 ? fams[0].versions[0] : undefined)
  return { levels: v?.efforts ?? info.efforts ?? [], fallback: info.defaultEffort ?? v?.defaultEffort }
}
export const isProvider = (v: unknown): v is ProviderId => PROVIDERS.includes(v as ProviderId)
