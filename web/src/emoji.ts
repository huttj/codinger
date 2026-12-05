// Emoji for reactions: the ones you use most and last come first (shared/emoji.ts), and the
// full list (names from unicode-emoji-json) loads only when you search it. The server keeps the
// scores in its settings, so every browser has them; this browser keeps a copy for when the
// server has none yet.

import { bumpEmoji, cleanEmojiUse, emojiScore, isTone, noTone, sessionBoost, setOwnTone, TONES, withTone, type EmojiUse } from '../../shared/emoji.ts'
import { api, changed, state } from './store.ts'

const KEY = 'codinger.emoji'
const DEFAULT = ['👍', '❤️', '🎉', '💪', '😂', '🤔', '🙏', '👀', '🔥', '🙌']

// Until October 2026 this browser kept only a count for each emoji: those start as uses of today.
let local: EmojiUse = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}.use`) ?? 'null')
    if (v) return cleanEmojiUse(v)
    const counts: Record<string, number> = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0).map(([e, n]) => [e, { s: n, t: Date.now() }]))
  } catch { return {} }
})()
const uses = (): EmojiUse => state.settings.emoji ?? local

// The skin tone you chose in the picker: the server keeps it, so every browser has it; this
// browser keeps a copy for when the server has none yet.
export function emojiTone(): string {
  const t = state.settings.emojiTone ?? localStorage.getItem(`${KEY}.tone`)
  return isTone(t) ? t : ''
}
export function setEmojiTone(t: string) {
  localStorage.setItem(`${KEY}.tone`, t)
  state.settings = { ...state.settings, emojiTone: t }
  changed()
  void api('/api/settings', 'PUT', { emojiTone: t }).catch(() => {})
}
// The emoji you gave a tone of their own (a long press in the picker), in place of the one tone.
const ownTones = (): Record<string, string> => {
  if (state.settings.emojiTones) return state.settings.emojiTones
  try { return JSON.parse(localStorage.getItem(`${KEY}.tones`) ?? '{}') } catch { return {} }
}
// The tone of one emoji: back to the one tone when it is the same.
export function setOwnEmojiTone(e: string, t: string) {
  const tone = t === emojiTone() ? null : t
  const own = setOwnTone(ownTones(), e, tone)
  localStorage.setItem(`${KEY}.tones`, JSON.stringify(own))
  state.settings = { ...state.settings, emojiTones: own }
  changed()
  void api('/api/settings', 'PUT', { emojiToneFor: { emoji: noTone(e), tone } }).catch(() => {})
}
// An emoji as the rows and the picker show it: in its own tone, else in your tone, if it has tones.
export const toned = (e: string) => withTone(e, ownTones()[noTone(e)] ?? emojiTone())
// Whether an emoji has tones to choose from.
export const hasTones = (e: string) => withTone(e, TONES[1]) !== noTone(e)

// The scores keep each emoji with no tone, so a change of tone keeps your order.
export function usedEmoji(toned: string, sid?: string) {
  const e = noTone(toned)
  const seed = state.settings.emoji ? undefined : local
  local = bumpEmoji(local, e)
  localStorage.setItem(`${KEY}.use`, JSON.stringify(local))
  void api('/api/settings', 'PUT', { emojiUsed: e, ...(sid ? { emojiSession: sid } : {}), ...(seed ? { emojiSeed: seed } : {}) }).catch(() => {})
}

// What a quick click on the reaction button puts on: the one you used last.
export function lastEmoji(): string {
  const u = uses()
  return toned(Object.keys(u).sort((a, b) => u[b].t - u[a].t)[0] ?? localStorage.getItem(`${KEY}.last`) ?? '👍')
}

// The n with the highest score, topped up from the defaults; 👍 stays first until something beats it.
// With a session: each emoji you used in that session gets a boost that doubles with each use
// there (shared/emoji.ts), so the emoji you use in the session move up fast, and your usual ones stay near the front.
export function topEmoji(n = 6, sid?: string): string[] {
  const u = uses(), now = Date.now()
  const score: Record<string, number> = {}
  for (const [e, x] of Object.entries(u)) score[noTone(e)] = (score[noTone(e)] ?? 0) + emojiScore(x, now)
  const top = Math.max(0, ...Object.values(score))
  for (const [e, x] of Object.entries((sid && state.settings.emojiSessions?.[sid]) || {})) score[noTone(e)] = (score[noTone(e)] ?? 0) + sessionBoost(x.n, top)
  const used = Object.keys(score).sort((a, b) => score[b] - score[a] || DEFAULT.indexOf(a) - DEFAULT.indexOf(b))
  return [...new Set([...used, ...DEFAULT])].slice(0, n).map(toned)
}

// words: what a search matches besides the name (emojilib's keywords, plus a few of ours).
export type EmojiInfo = { emoji: string; name: string; group: string; words: string[] }
const EXTRA: Record<string, string[]> = { '🫨': ['omg', 'wow', 'whoa'], '🤯': ['omg', 'wow'], '😮': ['omg', 'wow'], '🥳': ['yay', 'woohoo'], '🫶': ['love', 'thanks'], '🫡': ['ok', 'on it', 'yes sir'] }
let all: Promise<EmojiInfo[]> | null = null
export function allEmoji(): Promise<EmojiInfo[]> {
  all ??= Promise.all([import('unicode-emoji-json/data-by-emoji.json'), import('emojilib/dist/emoji-en-US.json')]).then(([m, k]) => {
    const kw = k.default as Record<string, string[]>
    return Object.entries(m.default as Record<string, { name: string; group: string }>).map(([emoji, v]) => ({
      emoji, name: v.name, group: v.group,
      words: [...(kw[emoji] ?? []), ...(EXTRA[emoji] ?? [])].map((w) => w.toLowerCase().replace(/_/g, ' ')),
    }))
  }).catch(() => {
    // Not loaded (a rebuild since this page loaded removes the old files): try again next time.
    all = null
    return []
  })
  return all
}

// Search by name and keywords, every word must match; exact keyword hits come first.
export function searchEmoji(list: EmojiInfo[], q: string): EmojiInfo[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const score = (e: EmojiInfo) => {
    let s = 0
    for (const w of words) {
      if (e.words.includes(w) || e.name === w) s += 3
      else if (e.name.split(' ').some((n) => n.startsWith(w)) || e.words.some((k) => k.startsWith(w))) s += 2
      else if (e.name.includes(w) || e.words.some((k) => k.includes(w))) s += 1
      else return 0
    }
    return s
  }
  return list.map((e) => [e, score(e)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([e]) => e)
}

// A comment that is only emoji is a reaction.
export const isReaction = (text: string) => !!text.trim() && /^[\p{Extended_Pictographic}\p{Emoji_Component}‍️\s]+$/u.test(text.trim()) && !/^[\d#*\s]+$/.test(text.trim())
