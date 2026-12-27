// Every Lucide icon, with its search words (shared/lucide.json), which the page fetches the first
// time it needs it; and the icons in the text of an agent (":lucide-circle-check:", shared/lucidetext.ts).
import lucideUrl from '../../shared/lucide.json?url'
import { WS_ICONS } from '../../shared/wsicons.ts'

// name → [the inside of its SVG, its search words]
export type AllIcons = Record<string, [string, string]>
let all: AllIcons | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

export const allIcons = () => all
export const onIcons = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export function loadIcons(): Promise<void> {
  return loading ??= fetch(lucideUrl).then((r) => { if (!r.ok) throw new Error(`icons: ${r.status}`); return r.json() }).then((x: AllIcons) => {
    all = x
    document.querySelectorAll<HTMLElement>('[data-lucide]').forEach((el) => { el.outerHTML = textIcon(el.dataset.lucide!) })
    for (const l of listeners) l()
  }).catch((e) => { loading = null; console.warn(e) })
}

// The body of an icon; null: no such icon; undefined: the icons are still loading.
export function iconBody(name: string): string | null | undefined {
  const own = Object.hasOwn(WS_ICONS, name) ? WS_ICONS[name] : undefined
  if (own) return own
  if (all) return Object.hasOwn(all, name) ? all[name][0] : null
  void loadIcons()
  return undefined
}

// The HTML of an icon in a text, as high as the text. While the icons load it is an empty box, which
// loadIcons fills. A name that is no icon shows as it was written.
export function textIcon(name: string): string {
  const body = iconBody(name)
  if (body === null) return `:lucide-${name}:`
  if (body === undefined) return `<span class="text-icon" data-lucide="${name}"></span>`
  return `<svg class="text-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}
