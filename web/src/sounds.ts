// Sounds in this browser (Settings → General): when a session finishes, asks something, needs a
// permission or stops with an error, and, if you want, for what you do on the page: felt.ts decides which
// sound an action makes, and gestures.ts makes it. ruido plays each sound with Web Audio, so there
// are no audio files. It loads only when sounds are on.

import { useSyncExternalStore } from 'react'
import type { Emphasis } from '@anaarsonist/ruido'
import { onChanged, state } from './store.ts'
import { look, soundOf } from './felt.ts'
import type { Gesture } from './gestures.ts'
import type { SessionMeta, Status } from '../../shared/types.ts'

export const SOUND_SETS = [['glass', 'Glass'], ['wood', 'Wood'], ['synth', 'Synth'], ['plastic', 'Plastic']] as const
export const VOLUMES = [[0.3, 'Low'], [0.6, 'Medium'], [1, 'High']] as const
export type Sounds = { on: boolean; set: typeof SOUND_SETS[number][0]; volume: number; buttons: boolean }
type Cue = 'success' | 'notify' | 'error'

// Each change is written at once, and the other tabs of this browser take it over: with sounds
// turned off in one tab, no other tab plays them.
const KEY = 'codinger.sounds'
const OFF: Sounds = { on: false, set: 'glass', volume: 0.6, buttons: false }
function read(): Sounds {
  try { return { ...OFF, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return OFF }
}
let sounds = read()
const listeners = new Set<() => void>()
function use(s: Sounds) {
  sounds = s
  void apply()
  for (const l of listeners) l()
}
export const useSounds = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => sounds)
export function setSounds(p: Partial<Sounds>) {
  const s = { ...sounds, ...p }
  localStorage.setItem(KEY, JSON.stringify(s))
  use(s)
}

type Lib = typeof import('@anaarsonist/ruido') & { themes: typeof import('@anaarsonist/ruido/themes'); gestureCue: typeof import('./gestures.ts').gestureCue }
let lib: Lib | undefined
let loading: Promise<Lib> | undefined
export const loadSounds = () => loading ??= Promise.all([import('@anaarsonist/ruido'), import('@anaarsonist/ruido/themes'), import('./gestures.ts')])
  .then(([core, themes, { gestureCue }]) => lib = { ...core, themes, gestureCue })
  .catch((e) => { loading = undefined; throw e })

async function apply() {
  if (!sounds.on) { lib?.setEnabled(false); return }
  const l = lib ?? await loadSounds().catch(() => undefined)
  l?.setEnabled(sounds.on)
  l?.setTheme(l.themes[sounds.set] ?? l.themes.glass)
  l?.setVolume(sounds.volume)
}

export async function playSound(cue: Cue, emphasis: Emphasis = 'normal') {
  if (!sounds.on) return
  if (!lib) await apply()
  // A little higher or lower, faster or slower each time.
  lib?.play(cue, { emphasis, pitch: Math.random() * 0.8 - 0.4, stretch: 0.95 + Math.random() * 0.1 })
}

// The sound of something you did. It comes from the side of the page where you did it.
// sample: you choose the sounds in Settings, so it plays also when these sounds are off.
let lastAt = 0
export function playGesture(g: Gesture, o: { size?: number; x?: number; sample?: boolean } = {}) {
  if (!sounds.on || !(sounds.buttons || o.sample) || !lib) return
  lastAt = performance.now()
  lib.play(lib.gestureCue(g, sounds.set, o.size), { pan: o.x ? (o.x / innerWidth - 0.5) * 0.5 : 0 })
}

function watchActions() {
  let latest = 0        // the number of the last action: only that one gets a second look
  let handled = false   // this press made its sound when the pointer went down (a menu that opens then)
  const act = (e: Event) => {
    if (!sounds.on || !sounds.buttons || !lib) return
    const type = e.type, t = e.target as Element, x = (e as MouseEvent).clientX
    if (type === 'pointerdown') handled = false
    // Plain keys are typing: a list that opens while you type is silent.
    if (e instanceof KeyboardEvent && !(e.metaKey || e.ctrlKey || e.altKey || e.key === 'Escape' || e.key === 'Enter')) return
    // A checkbox has a sound of its own, below.
    const box = t.closest?.('label')?.querySelector('input[type=checkbox], input[type=radio]') || t.matches?.('input[type=checkbox], input[type=radio]')
    const n = ++latest
    const before = look(t)
    const judge = (press: boolean, first = false) => {
      const s = soundOf(before, press, e instanceof KeyboardEvent && e.key === 'Enter')
      // A release over an item of a menu clicks it: that click, which comes next, has the sound.
      if (first && type === 'pointerup' && s && s.g !== 'react') return false
      // One action can send several events (Enter on a button: a key, then a click).
      if (!s || performance.now() - lastAt < 50) return !!s
      if (type !== 'click') handled = true
      playGesture(s.g, { size: s.size, x })
      return true
    }
    // What opens a moment later (its data had to come first) still gets its sound.
    setTimeout(() => { if (!judge(type === 'click' && !handled && !box, true)) setTimeout(() => { if (n === latest) judge(false) }, 60) })
  }
  for (const t of ['pointerdown', 'pointerup', 'click', 'keydown', 'contextmenu']) addEventListener(t, act, { capture: true, passive: true })
  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement
    if (t.matches?.('input[type=checkbox], input[type=radio]')) playGesture(t.checked ? 'switchOn' : 'switchOff', { x: t.getBoundingClientRect().x })
  })
}

// The status a turn ended with, as a sound.
function cueOf(s: SessionMeta): [Cue, Emphasis] | undefined {
  if (s.status === 'permission') return ['notify', 'strong']
  if (s.status === 'asking') return ['notify', 'normal']
  if (s.status === 'error') return ['error', 'normal']
  // A child reports to its parent, which has its own sound when it finishes.
  if ((s.status === 'waiting' || s.status === 'idle') && !s.parentId) return ['success', 'normal']
}

// Several tabs can show the same session: the first one to take the lock plays the sound. A tab
// you have not used since it loaded may not play audio, so it does not take it.
function once(name: string, play: () => void) {
  if (!navigator.userActivation?.hasBeenActive && navigator.userActivation) return
  if (!navigator.locks) { play(); return }
  void navigator.locks.request(`codinger.sound.${name}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return
    play()
    await new Promise((r) => setTimeout(r, 3000))
  })
}

const was = new Map<string, Status>()
function watch() {
  for (const s of state.sessions) {
    const before = was.get(s.id)
    if (before === s.status) continue
    was.set(s.id, s.status)
    if (before !== 'working' || !sounds.on || s.archived || s.kind !== 'worker') continue
    // A message that waited starts the next turn at once: then the session did not finish.
    setTimeout(() => {
      const now = state.sessions.find((x) => x.id === s.id)
      const cue = now && cueOf(now)
      if (!cue) return
      const onView = state.selected === s.id && !state.page && document.hasFocus()
      once(s.id, () => void playSound(cue[0], onView ? 'subtle' : cue[1]))
    }, 700)
  }
}

export function startSounds() {
  void apply()
  addEventListener('storage', (e) => { if (e.key === KEY) use(read()) })
  // A browser lets a page play audio only after you use the page: get it ready at the first press or key.
  const ready = () => {
    if (!sounds.on || !lib) return
    void lib.unlock()
    for (const t of ['pointerdown', 'touchend', 'keydown']) removeEventListener(t, ready, true)
  }
  for (const t of ['pointerdown', 'touchend', 'keydown']) addEventListener(t, ready, { capture: true, passive: true })
  onChanged(watch)
  watch()
  watchActions()
}
