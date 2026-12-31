// The keys you can change in Settings → Keyboard. A key is written "mod+shift+o":
// mod is ⌘ on a Mac and Ctrl elsewhere. An empty one: the action has no key.

export const KEY_ACTIONS = [
  { id: 'search', label: 'Search', key: 'mod+k' },
  { id: 'new', label: 'New session', key: 'mod+o' },
  { id: 'sidebar', label: 'Hide or show the sidebar', key: 'mod+\\' },
] as const
export type KeyAction = typeof KEY_ACTIONS[number]['id']
export type Keymap = Partial<Record<KeyAction, string>>

// Only known actions, each with a key that has ⌘/Ctrl or Alt: any other key is for typing.
export function cleanKeymap(x: unknown): Keymap {
  const out: Keymap = {}
  if (x && typeof x === 'object') for (const a of KEY_ACTIONS) {
    const k = (x as Record<string, unknown>)[a.id]
    if (typeof k === 'string' && k !== a.key && /^$|^(?=mod|alt)(mod\+)?(alt\+)?(shift\+)?[^\s+A-Z]$/.test(k)) out[a.id] = k
  }
  return out
}
