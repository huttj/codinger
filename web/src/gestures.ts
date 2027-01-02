// The sounds of what you do on the page (sounds.ts picks which): a thing that appears or opens is moving
// air, with a slow start and no click; a button is a small knock; a press that changes nothing is a
// dull thud. Each play builds its sound again with other random values, so no two are the same.

import { defineCue, type Cue, type LayerInput } from '@anaarsonist/ruido'
import { air, click, knock, struck, thud, tick, tone } from '@anaarsonist/ruido/layers'

export type SoundSet = 'glass' | 'wood' | 'synth' | 'plastic'
export const GESTURES = ['tap', 'pick', 'press', 'release', 'dull', 'switchOn', 'switchOff', 'popIn', 'popOut', 'dialogIn', 'dialogOut', 'expand', 'collapse', 'slideIn', 'slideOut', 'send', 'react'] as const
export type Gesture = typeof GESTURES[number]

// One of five steps from -1 to 1, never the same twice in a row, with a little noise on it.
let last = -1
function step(): number {
  let i = Math.floor(Math.random() * 4)
  if (i >= last && last >= 0) i++
  last = i
  return i / 2 - 1 + (Math.random() - 0.5) * 0.3
}
const near = (x: number, by: number) => x * (1 + (Math.random() * 2 - 1) * by)

// How bright the air is in each set.
const AIR: Record<SoundSet, number> = { glass: 1.25, wood: 0.75, synth: 1.05, plastic: 1 }

// Air that moves: two bands that sweep together, the lower one a little late. rise: how long it grows.
function woosh(set: SoundSet, from: number, to: number, rise: number, fall: number, peak: number): LayerInput[] {
  const s = step(), b = AIR[set] * (1 + 0.1 * s), t = near(1 - 0.1 * s, 0.08)
  return [
    air(near(from * b, 0.08), near(to * b, 0.12), { attack: rise * t, decay: fall * t, peak: near(peak, 0.12), q: near(1.1, 0.2) }),
    air(near(from * b * 0.45, 0.1), near(to * b * 0.45, 0.1), { attack: rise * t * 1.2, decay: fall * t, peak: near(peak * 0.7, 0.2), q: 0.8, offset: near(0.008, 0.6) }),
    // A breath of the set's own tone under it, which fades in as the air does.
    ...(set === 'synth' ? [tone({ frequency: near(from * 0.5, 0.03), glideTo: near(to * 0.4, 0.03), glideTime: rise + fall, attack: rise, decay: fall, peak: peak * 0.12 })] : []),
    ...(set === 'glass' ? [tone({ frequency: near(1318, 0.02), attack: rise * 1.3, decay: fall * 1.4, peak: peak * 0.05 })] : []),
  ]
}

// The knock of a button. hard: 0 to 1; high: its pitch.
function body(set: SoundSet, hard: number, high = 1): LayerInput[] {
  const s = step(), f = high * (1 + 0.035 * s), p = near(hard, 0.15)
  switch (set) {
    case 'glass': return [
      tick(near(4300 * f, 0.1), { peak: 0.1 * p }),
      struck({ frequency: 1175 * f, material: 'glass', decay: near(0.11, 0.2), peak: 0.045 * p, hardness: 0 }),
      knock(near(290 * f, 0.04), { decay: near(0.026, 0.15), peak: 0.17 * p }),
    ]
    case 'wood': return [
      struck({ frequency: 560 * f, material: 'wood', decay: near(0.075, 0.2), peak: 0.13 * p, hardness: near(1500, 0.25), contact: 0.07 * p }),
      knock(near(210 * f, 0.05), { decay: near(0.03, 0.15), peak: 0.17 * p }),
    ]
    case 'synth': return [
      tone({ frequency: 620 * f, glideTo: 540 * f, glideTime: 0.03, attack: 0.002, decay: near(0.06, 0.2), peak: 0.1 * p }),
      tick(near(3000 * f, 0.15), { peak: 0.06 * p }),
    ]
    case 'plastic': return [
      click(near(2500 * f, 0.08), { peak: 0.2 * p }),
      knock(near(370 * f, 0.05), { decay: near(0.018, 0.2), peak: 0.2 * p }),
    ]
  }
}

// size: 0 to 1, how much of the page opened or closed: more is longer and deeper.
function layers(g: Gesture, set: SoundSet, size: number): LayerInput[] {
  const long = 0.75 + size * 0.7, deep = 1.15 - size * 0.35
  switch (g) {
    case 'tap': return body(set, 0.7)
    // An item of a menu, which closes: softer and lower than a button.
    case 'pick': return body(set, 0.4, 0.85)
    // A button that stays down: firmer and lower, and it settles just after.
    case 'press': return [...body(set, 1, 0.88), tick(near(1900, 0.15), { peak: 0.05, offset: near(0.055, 0.2) })]
    // It comes up again: nearly as dull as a press that does nothing, with a trace of the button in it.
    case 'release': return [...layers('dull', set, size), ...body(set, 0.3, 0.8)]
    // It was down already: the finger lands on something that does not move. Low, but not so low
    // that the speakers of a laptop or a phone lose it.
    case 'dull': return [thud(near(650, 0.12), { color: 'pink', attack: 0.003, decay: near(0.05, 0.2), peak: 0.4 }), knock(near(190, 0.06), { attack: 0.003, decay: near(0.045, 0.15), peak: 0.2 })]
    case 'switchOn': return [...body(set, 0.45, 0.85), ...body(set, 0.6, 1.2).map((l) => shift(l, near(0.032, 0.15)))]
    case 'switchOff': return [...body(set, 0.55, 1.1), ...body(set, 0.45, 0.78).map((l) => shift(l, near(0.032, 0.15)))]
    case 'popIn': return woosh(set, 650, 2100, 0.045, 0.2, 0.2)
    case 'popOut': return woosh(set, 1700, 600, 0.02, 0.19, 0.15)
    case 'dialogIn': return woosh(set, 320, 1500, 0.09, 0.42, 0.24)
    case 'dialogOut': return woosh(set, 1200, 300, 0.035, 0.34, 0.18)
    case 'expand': return woosh(set, 420 * deep, 1250 * deep, 0.055 * long, 0.28 * long, 0.2)
    case 'collapse': return woosh(set, 1100 * deep, 380 * deep, 0.03 * long, 0.25 * long, 0.16)
    case 'slideIn': return woosh(set, 260, 900, 0.1, 0.38, 0.26)
    case 'slideOut': return woosh(set, 800, 240, 0.045, 0.34, 0.2)
    // It leaves: the air goes up and away.
    case 'send': return woosh(set, 500, 3400, 0.09, 0.42, 0.24)
    case 'react': { const f = 1 + 0.12 * step(); return [tone({ frequency: 330 * f, glideTo: near(800 * f, 0.05), glideTime: 0.045, attack: 0.004, decay: near(0.06, 0.15), peak: 0.16 })] }
  }
}
// A layer, or the layers of one knock, a moment later.
const shift = (l: LayerInput, by: number): LayerInput => Array.isArray(l) ? l.map((x: LayerInput) => shift(x, by)) : { ...(l as Extract<LayerInput, { kind: string }>), offset: (l as { offset: number }).offset + by }

// Measured, so that each sound is as loud in every set (SETS, in this order), and all of them are well
// below the sounds of a session. Measure them again after a change to layers().
const SETS: SoundSet[] = ['glass', 'wood', 'synth', 'plastic']
const GAIN: Record<Gesture, [number, number, number, number]> = {
  tap: [1.86, 1.33, 2.5, 2.55],
  pick: [1.86, 1.33, 2.5, 2.55],
  press: [1.66, 1.25, 2.06, 2.41],
  release: [1.01, 0.95, 1.02, 1.12],
  dull: [1.16, 1.07, 1.11, 1.09],
  switchOn: [0.74, 0.54, 0.91, 0.79],
  switchOff: [0.99, 0.69, 1.14, 1.1],
  popIn: [0.71, 0.96, 0.7, 0.94],
  popOut: [0.91, 1.09, 0.8, 1.04],
  dialogIn: [0.76, 1.15, 0.8, 0.99],
  dialogOut: [0.74, 0.98, 0.69, 0.91],
  expand: [0.7, 1.02, 0.76, 0.91],
  collapse: [0.75, 0.99, 0.69, 0.89],
  slideIn: [0.68, 1.09, 0.78, 0.95],
  slideOut: [0.61, 0.8, 0.59, 0.75],
  send: [0.59, 0.78, 0.55, 0.71],
  react: [1.23, 1.24, 1.19, 1.19],
}
export const gestureCue = (g: Gesture, set: SoundSet, size = 0.3): Cue =>
  defineCue({ layers: layers(g, set, size), gain: GAIN[g][SETS.indexOf(set)], room: 0, retrigger: 'stack' })
