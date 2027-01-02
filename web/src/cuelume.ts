// Which of cuelume's fourteen cues each sound of Codinger is. cuelume plays its frequent cues a little
// different each time by itself.

import { play, setVolume as cueVolume, type PlayOptions, type SoundName, type ThemeName } from 'cuelume'

export { setEnabled, unlock } from 'cuelume'
// cuelume is soft, and its volume stops at 1: so Low and Medium come closer to High.
export const setVolume = (v: number) => cueVolume(Math.sqrt(v))

// What you do on the page (felt.ts decides which). menu: a menu or a popup opens. release: a pressed
// button comes up again. dull: a press on something that was down already.
export type Gesture = 'tap' | 'pick' | 'press' | 'release' | 'dull' | 'switchOn' | 'switchOff' | 'menu' | 'dialogIn' | 'dialogOut' | 'expand' | 'collapse' | 'slideIn' | 'slideOut' | 'send' | 'react'

// volume: on top of cuelume's own levels, so that what you do stays well below the sounds of a session.
const GESTURE: Record<Gesture, [SoundName, PlayOptions]> = {
  tap: ['tap', { emphasis: 'subtle' }],
  pick: ['select', { emphasis: 'subtle' }],
  press: ['tap', {}],
  release: ['type', { emphasis: 'subtle', key: 'delete' }],
  dull: ['type', { emphasis: 'subtle', key: 'delete', volume: 0.7 }],
  switchOn: ['toggle', { emphasis: 'subtle', direction: 'forward' }],
  switchOff: ['toggle', { emphasis: 'subtle', direction: 'back' }],
  menu: ['select', { emphasis: 'subtle', volume: 0.5 }],
  dialogIn: ['open', { volume: 0.5 }],
  dialogOut: ['close', { volume: 0.4 }],
  expand: ['open', { emphasis: 'subtle', volume: 0.4 }],
  collapse: ['close', { emphasis: 'subtle', volume: 0.35 }],
  slideIn: ['navigate', { direction: 'forward', volume: 0.5 }],
  slideOut: ['navigate', { direction: 'back', volume: 0.4 }],
  send: ['navigate', { emphasis: 'strong', direction: 'forward', volume: 0.5 }],
  react: ['tap', { theme: 'bubble', volume: 0.8 }],
}
const SESSION = { success: 'success', notify: 'attention', error: 'error' } as const

export const playGesture = (g: Gesture, theme: ThemeName) => { const [cue, o] = GESTURE[g]; play(cue, { theme, ...o }) }
export const playSession = (c: keyof typeof SESSION, emphasis: PlayOptions['emphasis'], theme: ThemeName) => play(SESSION[c], { theme, emphasis })
