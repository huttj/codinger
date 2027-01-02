// A link that shows a session in this tab. Cmd+click, Ctrl+click, a middle click and the browser's own
// menu work as on any link. Use it, not a button, for each control that only shows a session.

import type React from 'react'
import { select } from '../store.ts'
import { appWindow, artifactWindow, newTab, sessionUrl } from '../url.ts'

// A click that the browser handles itself: one for a new tab or a new window, or a download.
export const browsersClick = (e: React.MouseEvent) => newTab(e) || e.shiftKey || e.altKey

// go: what a plain click does, when it does more than show the session. A tab with only an artifact or
// an app has no place for a session, so there the link loads the session's page.
export function ToSession({ id, go, onClick, ...rest }: { id: string; go?(): void } & Omit<React.ComponentProps<'a'>, 'href' | 'id'>) {
  return <a {...rest} href={sessionUrl(id)} onClick={(e) => {
    onClick?.(e)
    if (artifactWindow || appWindow || browsersClick(e)) return
    e.preventDefault()
    if (go) go()
    else select(id)
  }} />
}
