// Which of cuelume's fourteen cues each sound of Codinger is. cuelume plays its frequent cues a little
// different each time by itself.

import { play, setVolume as cueVolume, unlock, type PlayOptions, type SoundName, type ThemeName } from 'cuelume'
import { playPaper, wakePaper } from './paper.ts'

export { setEnabled } from 'cuelume'
// Open the audio before a sound needs it. Each lets go of it again about a second after the last call.
export const wake = () => { void unlock(); wakePaper() }
// cuelume is soft, and its volume stops at 1: so Low and Medium come closer to High.
let volume = 1
export const setVolume = (v: number) => { volume = Math.sqrt(v); cueVolume(volume) }

// What you do on the page (felt.ts decides which). menu: a menu or a popup opens. release: a pressed
// button comes up again. dull: a press on something that was down already.
// turn: another session shows.
export type Gesture = 'tap' | 'pick' | 'press' | 'release' | 'dull' | 'switchOn' | 'switchOff' | 'menu' | 'dialogIn' | 'dialogOut' | 'expand' | 'collapse' | 'slideIn' | 'slideOut' | 'send' | 'react' | 'turn'

// The numbers: the volume in each set (SETS, in this order), on top of cuelume's own levels. They are
// measured (A-weighted, over 85 ms, as long air sounds louder than a short click with the same peak), so
// that no action stands out and all stay well below the sounds of a session. Trackpad is softer as a whole.
const SETS: ThemeName[] = ['default', 'mech', 'bubble', 'press']
const GESTURE: Record<Exclude<Gesture, 'turn'>, [SoundName, PlayOptions, [number, number, number, number]]> = {
  tap: ['tap', { emphasis: 'subtle' }, [0.81, 1, 0.89, 1]],
  pick: ['select', { emphasis: 'subtle' }, [1, 0.86, 0.87, 0.63]],
  press: ['tap', {}, [0.55, 0.71, 0.66, 1]],
  release: ['type', { emphasis: 'subtle', key: 'delete' }, [0.91, 1, 0.65, 0.6]],
  dull: ['type', { emphasis: 'subtle', key: 'delete' }, [0.72, 0.93, 0.51, 0.48]],
  switchOn: ['toggle', { emphasis: 'subtle', direction: 'forward' }, [0.84, 0.92, 1, 1]],
  switchOff: ['toggle', { emphasis: 'subtle', direction: 'back' }, [1, 1, 0.75, 1]],
  menu: ['select', { emphasis: 'subtle' }, [0.72, 0.48, 0.49, 0.35]],
  dialogIn: ['open', { emphasis: 'subtle' }, [0.31, 0.31, 0.54, 0.53]],
  dialogOut: ['close', { emphasis: 'subtle' }, [0.33, 0.46, 0.34, 0.95]],
  expand: ['open', { emphasis: 'subtle' }, [0.24, 0.25, 0.43, 0.42]],
  collapse: ['close', { emphasis: 'subtle' }, [0.26, 0.37, 0.27, 0.85]],
  slideIn: ['navigate', { emphasis: 'subtle', direction: 'forward' }, [0.27, 0.24, 0.47, 0.17]],
  slideOut: ['navigate', { emphasis: 'subtle', direction: 'back' }, [0.22, 0.2, 0.21, 0.11]],
  send: ['navigate', { emphasis: 'subtle', direction: 'forward' }, [0.33, 0.3, 0.59, 0.19]],
  react: ['tap', { theme: 'bubble' }, [0.53, 0.53, 0.53, 0.27]],
}
const PAPER = [0.034, 0.034, 0.034, 0.019]
const SESSION = { success: 'success', notify: 'attention', error: 'error' } as const

export function playGesture(g: Gesture, theme: ThemeName) {
  const set = SETS.indexOf(theme)
  if (g === 'turn') { playPaper(PAPER[set] * volume); return }
  const [cue, o, volumes] = GESTURE[g]
  play(cue, { theme, ...o, volume: volumes[set] })
}
export const playSession = (c: keyof typeof SESSION, emphasis: PlayOptions['emphasis'], theme: ThemeName) => play(SESSION[c], { theme, emphasis })
