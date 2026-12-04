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

export type ProviderModel = { id: string; label: string; context?: number }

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
  runs: boolean
  error?: string
}

export const providerOf = (m: { provider?: ProviderId }): ProviderId => m.provider ?? 'claude'
export const isProvider = (v: unknown): v is ProviderId => PROVIDERS.includes(v as ProviderId)
