// The model families a session can run and the versions of each, newest first.
// An alias (opus, sonnet...) runs the version Claude Code picks for it; a full
// ID runs that version. The server adds versions released after this build
// (server/models.ts), so this list needs an edit only to drop a retired one.

export const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const

export const VERSIONS: Record<string, { id: string; version: string }[]> = {
  opus: [
    { id: 'claude-opus-5-5', version: '5.5' },
    { id: 'claude-opus-5', version: '5' },
    { id: 'claude-opus-4-8', version: '4.8' },
    { id: 'claude-opus-4-7', version: '4.7' },
    { id: 'claude-opus-4-6', version: '4.6' },
  ],
  sonnet: [
    { id: 'claude-sonnet-5-5', version: '5.5' },
    { id: 'claude-sonnet-5', version: '5' },
    { id: 'claude-sonnet-4-6', version: '4.6' },
  ],
  haiku: [
    { id: 'claude-haiku-5-5', version: '5.5' },
    { id: 'claude-haiku-4-5', version: '4.5' },
  ],
  fable: [
    { id: 'claude-fable-5-1', version: '5.1' },
    { id: 'claude-fable-5', version: '5' },
  ],
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

// claude-opus-4-8 → { family: 'opus', version: '4.8' }; an alias → its family, no version.
export function parseModel(model: string): { family: string; version: string | null } {
  if (!model.includes('-')) return { family: model, version: null }
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)/.exec(model)
  return m ? { family: m[1], version: m[2].replace('-', '.') } : { family: model, version: null }
}

// "Opus 4.8", or "Opus" for an alias.
export function modelLabel(model: string): string {
  const { family, version } = parseModel(model)
  // Another agent's model: gpt-6.1-sol → GPT-6.1 Sol, gemini-4-hydrogen-low → Gemini 4 Hydrogen Low.
  if (!version && !(FAMILIES as readonly string[]).includes(family)) {
    return model.replace(/^gpt-/i, 'GPT\u2011').split('-').map((w) => w && /^[a-z]/.test(w) ? cap(w) : w).join(' ').replace('\u2011', '-')
  }
  return version ? `${cap(family)} ${version}` : cap(family)
}

// An ID without a date: claude-opus-4-8, claude-sonnet-5.
export const MODEL_ID = /^claude-(opus|sonnet|haiku|fable)-\d{1,2}(-\d)?$/

const num = (version: string) => version.split('.').map(Number)
const newer = (a: string, b: string) => { const [x, y] = [num(a), num(b)]; return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0) }

// The newest version of a family, of the built-in ones.
export function newestBuiltIn(family: string): string | undefined { return VERSIONS[family]?.[0]?.version }
export const isNewer = (a: string, b: string) => newer(a, b) > 0

// VERSIONS with the IDs found after the build, newest first.
export function mergeVersions(found: string[]): Record<string, { id: string; version: string }[]> {
  const out: Record<string, { id: string; version: string }[]> = {}
  for (const f of FAMILIES) out[f] = [...VERSIONS[f]]
  for (const id of found) {
    if (!MODEL_ID.test(id)) continue
    const { family, version } = parseModel(id)
    if (out[family] && version && !out[family].some((v) => v.id === id)) out[family].push({ id, version })
  }
  for (const f of FAMILIES) out[f].sort((a, b) => newer(b.version, a.version))
  return out
}
