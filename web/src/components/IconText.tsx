// A plain text of an agent with its icons drawn (":lucide-circle-check:", shared/lucidetext.ts), for
// the places that do not show markdown: a badge, a tag, a label, a suggested answer.
import { useSyncExternalStore } from 'react'
import { ICON_CODE } from '../../../shared/lucidetext.ts'
import { allIcons, iconBody, onIcons } from '../lucide.ts'

export function IconText({ text }: { text: string }) {
  // Draws again when the icons come, also when they come between the first draw and its effects.
  useSyncExternalStore(onIcons, allIcons)
  const has = text.includes(':lucide-')
  if (!has) return <>{text}</>
  // The odd parts are the names.
  return <>{text.split(new RegExp(ICON_CODE, 'g')).map((s, i) => {
    if (i % 2 === 0) return s
    const body = iconBody(s)
    return body === null ? `:lucide-${s}:` : <svg key={i} className="text-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: body ?? '' }} />
  })}</>
}
