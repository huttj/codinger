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
