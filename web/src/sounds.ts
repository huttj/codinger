// Sounds in this browser (Settings → General): when a session finishes, asks something, needs a
// permission or stops with an error, and, if you want, for what you do on the page: felt.ts decides which
// sound an action makes, and cuelume.ts which of cuelume's cues that is. cuelume makes each sound with
// Web Audio, so there are no audio files. It loads only when sounds are on.

import { useSyncExternalStore } from 'react'
import type { Emphasis, ThemeName } from 'cuelume'
import { onChanged, state } from './store.ts'
import { look, soundOf } from './felt.ts'
import type { Gesture } from './cuelume.ts'
import type { SessionMeta, Status } from '../../shared/types.ts'

// cuelume's name for each set, and ours.
export const SOUND_SETS: [ThemeName, string][] = [['default', 'Warm'], ['mech', 'Mechanical'], ['bubble', 'Bubble'], ['press', 'Trackpad']]
export const VOLUMES = [[0.3, 'Low'], [0.6, 'Medium'], [1, 'High']] as const
export type Sounds = { on: boolean; set: ThemeName; volume: number; buttons: boolean }
type Cue = 'success' | 'notify' | 'error'

// Each change is written at once, and the other tabs of this browser take it over: with sounds
// turned off in one tab, no other tab plays them.
const KEY = 'codinger.sounds'
const OFF: Sounds = { on: false, set: 'default', volume: 0.6, buttons: false }
function read(): Sounds {
  try {
    const s: Sounds = { ...OFF, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
    // A set that is gone: the first one.
    return SOUND_SETS.some(([x]) => x === s.set) ? s : { ...s, set: OFF.set }
  } catch { return OFF }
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

type Lib = typeof import('./cuelume.ts')
let lib: Lib | undefined
let loading: Promise<Lib> | undefined
export const loadSounds = () => loading ??= import('./cuelume.ts').then((l) => lib = l).catch((e) => { loading = undefined; throw e })

async function apply() {
  if (!sounds.on) { lib?.setEnabled(false); return }
  const l = lib ?? await loadSounds().catch(() => undefined)
  l?.setEnabled(sounds.on)
  l?.setVolume(sounds.volume)
}

export async function playSound(cue: Cue, emphasis: Emphasis = 'normal') {
  if (!sounds.on) return
  if (!lib) await apply()
  lib?.playSession(cue, emphasis, sounds.set)
}

// The sound of something you did.
// sample: you choose the sounds in Settings, so it plays also when these sounds are off.
let lastAt = 0
export function playGesture(g: Gesture, sample = false) {
  if (!sounds.on || !(sounds.buttons || sample) || !lib) return
  lastAt = performance.now()
  lib.playGesture(g, sounds.set)
}

function watchActions() {
  let latest = 0        // the number of the last action: only that one gets a second look
  let handled = false   // this press made its sound when the pointer went down (a menu that opens then)
  const act = (e: Event) => {
    if (!sounds.on || !sounds.buttons || !lib) return
    const type = e.type, t = e.target as Element
    if (type === 'pointerdown') handled = false
    // Plain keys are typing: a list that opens while you type is silent.
    if (e instanceof KeyboardEvent && !(e.metaKey || e.ctrlKey || e.altKey || e.key === 'Escape' || e.key === 'Enter')) return
    // A checkbox has a sound of its own, below.
    const box = t.closest?.('label')?.querySelector('input[type=checkbox], input[type=radio]') || t.matches?.('input[type=checkbox], input[type=radio]')
    const n = ++latest, at = performance.now()
    const before = look(t)
    const judge = (press: boolean, first = false) => {
      const s = soundOf(before, press, e instanceof KeyboardEvent && e.key === 'Enter')
      // A release over an item of a menu clicks it: that click, which comes next, has the sound.
      if (first && type === 'pointerup' && (s === 'pick' || s === 'none')) return false
      // The action made its own sound (a message that you send).
      if (lastAt >= at) return true
      // One action can send several events (Enter on a button: a key, then a click).
      if (!s || performance.now() - lastAt < 50) return !!s
      if (s === 'none') return true
      if (type !== 'click') handled = true
      playGesture(s)
      return true
    }
    // What opens a moment later (its data had to come first) still gets its sound.
    setTimeout(() => { if (!judge(type === 'click' && !handled && !box, true)) setTimeout(() => { if (n === latest) judge(false) }, 60) })
  }
  for (const t of ['pointerdown', 'pointerup', 'click', 'keydown', 'contextmenu']) addEventListener(t, act, { capture: true, passive: true })
  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement
    if (t.matches?.('input[type=checkbox], input[type=radio]')) playGesture(t.checked ? 'switchOn' : 'switchOff')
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

// The first sound after a silence would come late: the browser has to open the speakers first. So the audio
// wakes when you move the pointer, press, or hold a key such as ⌘, and stays awake for a while after that.
// A browser lets a page open the audio only after you pressed something on it. With only the sounds of
// sessions on, one time is enough: nobody hears that those are a little late.
const AWAKE = 30_000
function keepAwake() {
  let used = 0, timer = 0, woken = false
  const wake = () => {
    timer = 0
    if (!sounds.on || !lib || document.hidden || navigator.userActivation?.hasBeenActive === false) return
    if (woken && !sounds.buttons) return
    woken = true
    lib.wake()
    if (performance.now() - used < AWAKE) timer = window.setTimeout(wake, 700)
  }
  const use = (e: Event) => {
    if (e instanceof KeyboardEvent && !(e.metaKey || e.ctrlKey || e.altKey || e.key === 'Escape' || e.key === 'Enter')) return
    used = performance.now()
    if (!timer) wake()
  }
  for (const t of ['pointermove', 'pointerdown', 'touchend', 'keydown']) addEventListener(t, use, { capture: true, passive: true })
}

export function startSounds() {
  void apply()
  addEventListener('storage', (e) => { if (e.key === KEY) use(read()) })
  keepAwake()
  onChanged(watch)
  watch()
  watchActions()
}
