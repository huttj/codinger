// A small mark for each agent a session can run on: simple shapes after each service's
// logo, on the 16px grid of Icons.tsx, in a colour of the service (or the text colour when
// Settings › Appearance › Color logos is off: html.mono-logos). Not the logos themselves.
//
// Agents: Codinger ships no brand logos, and its UI does not mention them. If the user asks
// for the real logos, put the files in ~/.codinger/agent-logos/ on their machine (never in
// this repository): claude, chatgpt (or codex), gemini (both Google CLIs) or antigravity,
// copilot; .svg, .png, .jpg or .webp, up to 256 KB (server/providers.ts customLogos). While
// such files exist, Settings › Appearance shows a Logos row (LogoRow in AppearanceDialog.tsx)
// to switch back to these marks and to delete the files after a confirm.

import { useId, useSyncExternalStore } from 'react'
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

// Gemini: a four-point star with curved sides. In colour: blue, with red, yellow and green glows
// from the top, left and bottom (the .tint layers; their gradients come with each mark).
const STAR = 'M8 1.5C8.9 4.5 11.5 7.1 14.5 8C11.5 8.9 8.9 11.5 8 14.5C7.1 11.5 4.5 8.9 1.5 8C4.5 7.1 7.1 4.5 8 1.5Z'
const gemini = <>
  <path d={STAR} style={{ fill: 'var(--mark, currentColor)' }} stroke="none" />
  {['r', 'y', 'g'].map((k) => <path key={k} className="tint" d={STAR} style={{ fill: `var(--gem-${k})` }} stroke="none" />)}
</>

// Copilot: a face in flying goggles. In colour: Copilot's two ribbons, blue to green to yellow
// on the left lens, purple to pink to coral on the right, and coral below.
const copilot = <>
  <rect x="1.8" y="3.6" width="5.6" height="4.4" rx="2" style={{ stroke: 'var(--cp-l, currentColor)' }} />
  <rect x="8.6" y="3.6" width="5.6" height="4.4" rx="2" style={{ stroke: 'var(--cp-r, currentColor)' }} />
  <path d="M3 8.6v1.6c0 2.2 2.2 3.6 5 3.6s5-1.4 5-3.6V8.6M6.4 10.4v1M9.6 10.4v1" style={{ stroke: 'var(--cp-f, currentColor)' }} />
</>

const MARKS: Record<ProviderId, React.ReactNode> = { claude, codex: chatgpt, antigravity: gemini, gemini, copilot }

// The brand colours: Claude's orange, ChatGPT's green, Gemini's blue (with its glows), and the
// colours of Copilot's ribbons (in GRADIENTS).
const COLORS: Partial<Record<ProviderId, string>> = { claude: '#d97757', codex: '#74aa9c', gemini: '#3186ff', antigravity: '#3186ff' }

type Grad = { key: string; radial?: [number, number, number]; line?: [number, number, number, number]; stops: [number, string, number?][] }
const GRADIENTS: Partial<Record<ProviderId, Grad[]>> = {
  gemini: [
    { key: 'gem-r', radial: [6, 2.5, 6.5], stops: [[0, '#e5546b'], [0.3, '#e5546b'], [1, '#e5546b', 0]] },
    { key: 'gem-y', radial: [1.5, 9.5, 6], stops: [[0, '#f2c230'], [0.3, '#f2c230'], [1, '#f2c230', 0]] },
    { key: 'gem-g', radial: [8, 15, 5.5], stops: [[0, '#2fb47c'], [0.3, '#2fb47c'], [1, '#2fb47c', 0]] },
  ],
  copilot: [
    { key: 'cp-l', line: [0, 3, 0, 9], stops: [[0, '#0f8ddf'], [0.5, '#4dae70'], [1, '#e4be0d']] },
    { key: 'cp-r', line: [0, 3, 0, 9], stops: [[0, '#a454d9'], [0.5, '#c94faa'], [1, '#ed786f']] },
    { key: 'cp-f', line: [3, 0, 13, 0], stops: [[0, '#f3563d'], [1, '#ed786f']] },
  ],
}
GRADIENTS.antigravity = GRADIENTS.gemini

export function AgentLogo({ id, size = 14, className }: { id: ProviderId; size?: number; className?: string }) {
  const c = useCustomLogos()
  const uid = `m${useId().replace(/[^\w-]/g, '')}`
  const own = useStore().settings.appearance?.logos === 'off' ? undefined : c.logos[id]
  // A logo file: as a background in colour mode, as a mask filled with the text colour in
  // Desaturated mode (html.mono-logos) or when it is black only (styles.css).
  if (own) return <span className={`icon agent-logo own${c.mono.includes(id) ? ' mono' : ''}${className ? ' ' + className : ''}`} style={{ '--s': `${size}px`, '--logo': `url("${own}")` } as React.CSSProperties} aria-hidden />
  const grads = GRADIENTS[id] ?? []
  // The brand colour and each gradient's url go in --brand and --<key>-url; styles.css turns them
  // into the variables the mark's parts read, or into the text colour with Color logos off.
  const vars: Record<string, string> = Object.fromEntries(grads.map((g) => [`--${g.key}-url`, `url(#${uid}-${g.key})`]))
  return (
    <svg className={`icon agent-logo mark${className ? ' ' + className : ''}`} width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth={id === 'codex' ? 1.2 : 1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden
      style={{ ...(COLORS[id] ? { '--brand': COLORS[id] } : {}), ...vars } as React.CSSProperties}>
      {grads.length > 0 && <defs>{grads.map((g) => {
        const stops = g.stops.map(([o, col, a]) => <stop key={o} offset={o} stopColor={col} stopOpacity={a ?? 1} />)
        return g.radial
          ? <radialGradient key={g.key} id={`${uid}-${g.key}`} gradientUnits="userSpaceOnUse" cx={g.radial[0]} cy={g.radial[1]} r={g.radial[2]}>{stops}</radialGradient>
          : <linearGradient key={g.key} id={`${uid}-${g.key}`} gradientUnits="userSpaceOnUse" x1={g.line![0]} y1={g.line![1]} x2={g.line![2]} y2={g.line![3]}>{stops}</linearGradient>
      })}</defs>}
      {MARKS[id]}
    </svg>
  )
}
