// The keys of shared/keymap.ts in the page: which action a key press is for, and how a key shows.

import { KEY_ACTIONS, type KeyAction } from '../../shared/keymap.ts'
import { state } from './store.ts'

const mac = /Mac|iP/.test(navigator.platform)

export const keyOf = (a: KeyAction) => state.settings.keys?.[a] ?? KEY_ACTIONS.find((x) => x.id === a)!.key

// ⌘⇧O on a Mac, Ctrl+Shift+O elsewhere.
export function showKey(k: string): string {
  const parts = k.split('+'), key = parts.pop()!.toUpperCase()
  if (!mac) return [...parts.map((p) => ({ mod: 'Ctrl', alt: 'Alt', shift: 'Shift' })[p]), key].join('+')
  return (parts.includes('alt') ? '⌥' : '') + (parts.includes('shift') ? '⇧' : '') + (parts.includes('mod') ? '⌘' : '') + key
}

// A key press as text; null for a key with no ⌘, Ctrl or Alt, and for one that has no single character.
export function pressed(e: KeyboardEvent): string | null {
  if (!(e.metaKey || e.ctrlKey || e.altKey)) return null
  // Alt and Shift change the character of a key (⌥O is ø), so then its place on the keyboard names it.
  // So does another alphabet.
  const place = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1].toLowerCase()
  const key = place && (e.altKey || e.shiftKey || e.key > '\x7f') ? place : e.key.toLowerCase()
  if (key.length !== 1 || key === ' ' || key === '+') return null
  return `${e.metaKey || e.ctrlKey ? 'mod+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey ? 'shift+' : ''}${key}`
}

// A tooltip with the action's key, if it has one.
export const withKey = (label: string, a: KeyAction) => keyOf(a) ? `${label} (${showKey(keyOf(a))})` : label

export const isKey = (e: KeyboardEvent, a: KeyAction) => pressed(e) === keyOf(a)

// Why a key cannot be used; null when it can.
export function refused(k: string): string | null {
  if (/^mod\+(shift\+)?[ntwq]$/.test(k)) return `The browser keeps ${showKey(k)} for itself.`
  if (/^mod\+(shift\+)?[acvxyzsbi]$/.test(k)) return `${showKey(k)} is for editing text.`
  return null
}
