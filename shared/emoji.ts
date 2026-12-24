// How much you use each reaction emoji: a score that each use adds 1 to and that halves each
// two weeks: 2 uses today weigh about as much as 10 uses a month ago.
// s: the score at time t (ms); t: the last use.

export type EmojiUse = Record<string, { s: number; t: number }>

const HALF_LIFE = 14 * 24 * 3600e3

export const emojiScore = (u: { s: number; t: number }, now = Date.now()) => u.s * 2 ** (-(now - u.t) / HALF_LIFE)

// A copy of `use` with one more use of `e`, less the emoji whose score fell to almost nothing.
export function bumpEmoji(use: EmojiUse, e: string, now = Date.now()): EmojiUse {
  const out: EmojiUse = {}
  for (const [k, u] of Object.entries(use)) if (k !== e && emojiScore(u, now) >= 0.05) out[k] = u
  out[e] = { s: (use[e] ? emojiScore(use[e], now) : 0) + 1, t: now }
  return out
}

// Only entries of the right shape, from a request or an old file.
export function cleanEmojiUse(v: unknown): EmojiUse {
  const out: EmojiUse = {}
  if (v && typeof v === 'object') for (const [k, u] of Object.entries(v as Record<string, any>)) {
    if (k.length <= 32 && u && Number.isFinite(u.s) && u.s > 0 && Number.isFinite(u.t)) out[k] = { s: u.s, t: u.t }
  }
  return out
}

// Uses in each session: an emoji you use in a session gets a boost in that session's rows, which
// doubles with each use there. n: the uses in the session; t: the last use. Keeps the 50 sessions
// with the latest uses.
export type SessionEmoji = Record<string, Record<string, { n: number; t: number }>>

const lastUse = (u: Record<string, { t: number }>) => Math.max(0, ...Object.values(u).map((x) => x.t))

export function bumpSessionEmoji(all: SessionEmoji, sid: string, e: string, now = Date.now()): SessionEmoji {
  const u = { ...all[sid], [e]: { n: (all[sid]?.[e]?.n ?? 0) + 1, t: now } }
  return Object.fromEntries(Object.entries({ ...all, [sid]: u }).sort((a, b) => lastUse(b[1]) - lastUse(a[1])).slice(0, 50))
}

// The boost of n uses in a session, against the score of the emoji you use most: a quarter of
// it for one use, three quarters for two, 1.75 times for three. One use moves an emoji up to
// about the second or third place; three uses in a session put it in front of your most used one.
export const sessionBoost = (n: number, top: number) => Math.max(top, 1) * (2 ** n - 1) / 4

// Skin tones: '' (the default yellow) or one of the five Fitzpatrick modifiers.
export const TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'] as const
export const isTone = (t: unknown): t is string => typeof t === 'string' && (TONES as readonly string[]).includes(t)

// The families have no tones in Unicode's list, although their people do one by one.
const FAMILY = /^\u{1F46A}$|\u200d[\u{1F466}\u{1F467}\u{1F9D2}]/u

// The tones of single emoji, with one change: tone null takes the emoji off the list. At most 500.
export function setOwnTone(own: Record<string, string>, e: unknown, t: unknown): Record<string, string> {
  if (typeof e !== 'string' || !e || e.length > 32 || !(t === null || isTone(t))) return own
  const { [noTone(e)]: _, ...rest } = own
  return t === null ? rest : Object.fromEntries(Object.entries({ ...rest, [noTone(e)]: t }).slice(-500))
}

// `e` in tone `t`: the modifier goes after each person or hand in it, in place of a
// variation selector there. An emoji with no tones comes back as it is; `t` '' takes the tone off.
export function withTone(e: string, t: string): string {
  if (FAMILY.test(e)) return e
  if (!t) return noTone(e)
  // The 🤝 between two people (people holding hands) takes no tone: only the people do.
  return noTone(e).replace(/(\p{Emoji_Modifier_Base})\uFE0F?/gu, `$1${t}`).replace(`\u200d\u{1F91D}${t}\u200d`, '\u200d\u{1F91D}\u200d')
}

// `e` with no tone: the form the lists and the use scores keep. A hand or person with no colour of
// its own (✌, 🕵) gets its variation selector back, as unicode-emoji-json writes it.
export const noTone = (e: string) =>
  e.replace(/(\p{Emoji_Modifier_Base})[\u{1F3FB}-\u{1F3FF}]/gu, (_, b: string) => /\p{Emoji_Presentation}/u.test(b) ? b : `${b}\uFE0F`)

// A comment that is only emoji is a reaction.
export const isReaction = (text: string) => !!text.trim() && /^[\p{Extended_Pictographic}\p{Emoji_Component}‍️\s]+$/u.test(text.trim()) && !/^[\d#*\s]+$/.test(text.trim())
