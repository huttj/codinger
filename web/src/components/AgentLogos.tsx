// A small mark for each agent a session can run on: simple shapes after each service's
// logo, in currentColor on the 16px grid of Icons.tsx. Not the logos themselves. A logo
// file in ~/.codinger/agent-logos/ takes a mark's place (server/providers.ts customLogos).

import { useSyncExternalStore } from 'react'
import type { ProviderId } from '../../../shared/providers.ts'
import { api, useStore } from '../store.ts'

// The logo files of this machine, asked for once.
type Custom = { logos: Partial<Record<ProviderId, string>>; mono: ProviderId[] }
let custom: Custom = { logos: {}, mono: [] }
let asked = false
const subs = new Set<() => void>()
function subscribe(f: () => void) {
  subs.add(f)
  if (!asked) {
    asked = true
    void api<Custom>('/api/agent-logos', 'GET').then(setCustom).catch(() => {})
  }
  return () => { subs.delete(f) }
}
function setCustom(r: Custom | undefined) {
  if (!r?.logos) return
  custom = { logos: r.logos, mono: r.mono ?? [] }
  for (const g of subs) g()
}

// The logo files there are, for Settings.
export const useCustomLogos = (): Custom => useSyncExternalStore(subscribe, () => custom)

// Delete the logo files: Codinger's own marks show again.
export async function removeCustomLogos() { setCustom(await api<Custom>('/api/agent-logos', 'DELETE')) }

const ray = (deg: number, r0: number, r1: number) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return `M${(8 + r0 * c).toFixed(2)} ${(8 + r0 * s).toFixed(2)}L${(8 + r1 * c).toFixed(2)} ${(8 + r1 * s).toFixed(2)}`
}

// Claude: a burst of rays, long and short in turn.
const claude = <path d={Array.from({ length: 12 }, (_, i) => ray(i * 30 - 90, 1.6, i % 2 ? 4.6 : 6.4)).join('')} />

// ChatGPT: three loops turned 60 degrees apart, which cross in a six-sided knot.
const chatgpt = <>{[0, 60, 120].map((d) => <rect key={d} x="5.6" y="1.8" width="4.8" height="12.4" rx="2.4" transform={`rotate(${d} 8 8)`} />)}</>

// Gemini: a four-point star with curved sides.
const gemini = <path d="M8 1.5C8.4 5.1 10.9 7.6 14.5 8C10.9 8.4 8.4 10.9 8 14.5C7.6 10.9 5.1 8.4 1.5 8C5.1 7.6 7.6 5.1 8 1.5Z" fill="currentColor" stroke="none" />

// Copilot: a face in flying goggles.
const copilot = <>
  <rect x="1.8" y="3.6" width="5.6" height="4.4" rx="2" /><rect x="8.6" y="3.6" width="5.6" height="4.4" rx="2" />
  <path d="M3 8.6v1.6c0 2.2 2.2 3.6 5 3.6s5-1.4 5-3.6V8.6M6.4 10.4v1M9.6 10.4v1" />
</>

const MARKS: Record<ProviderId, React.ReactNode> = { claude, codex: chatgpt, antigravity: gemini, gemini, copilot }

export function AgentLogo({ id, size = 14, className }: { id: ProviderId; size?: number; className?: string }) {
  const c = useCustomLogos()
  const own = useStore().settings.appearance?.logos === 'off' ? undefined : c.logos[id]
  // A logo file: as a background in colour mode, as a mask filled with the text colour in
  // Desaturated mode (html.mono-logos) or when it is black only (styles.css).
  if (own) return <span className={`icon agent-logo own${c.mono.includes(id) ? ' mono' : ''}${className ? ' ' + className : ''}`} style={{ '--s': `${size}px`, '--logo': `url("${own}")` } as React.CSSProperties} aria-hidden />
  return (
    <svg className={`icon agent-logo${className ? ' ' + className : ''}`} width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth={id === 'codex' ? 1.2 : 1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {MARKS[id]}
    </svg>
  )
}
