// The plans of the agents' accounts and what they cost, to put their limits together (the sidebar's
// roll-up). No CLI reports a price: Codex reports its plan type (plus), Antigravity its tier
// (Google AI Pro · Trial), and GitHub Copilot's plan (free_limited_copilot). From that name Codinger
// suggests the list price a month, and you confirm or change it in Settings › Plan and cost
// (Settings.agentPlans). A trial or a free plan costs nothing, so it adds no weight.

import type { ProviderId } from './providers.ts'

// The list price a month for a plan name, or null when Codinger does not know the plan.
export function suggestedPrice(id: ProviderId, plan: string | undefined): number | null {
  const p = (plan ?? '').toLowerCase()
  if (!p) return null
  // Antigravity's "Starter Quota": the Gemini use an account gets with no Google AI plan.
  if (/trial|free|starter/.test(p)) return 0
  if (id === 'codex') return p === 'plus' ? 20 : p === 'pro' ? 200 : null
  if (id === 'antigravity' || id === 'gemini') return /ultra/.test(p) ? 249.99 : /\bpro\b/.test(p) ? 19.99 : null
  if (id === 'copilot') return /pro_plus|pro\+|proplus/.test(p) ? 39 : /enterprise/.test(p) ? 39 : /business/.test(p) ? 19 : /pro/.test(p) ? 10 : null
  return null
}

// One plan in the roll-up: the share of its window used (0–1), and what you pay for it a month
// (null: not known yet, so it is not in the number).
export type RollPlan = { id: ProviderId; share: number; usd: number | null }

// What you pay, as weights: the share of the capacity you pay for that you used in the current
// windows. Plans with no price are left out; with no weight at all, the most used plan's share.
export function rollUp(plans: RollPlan[]): { share: number; weighted: boolean } | null {
  if (!plans.length) return null
  const priced = plans.filter((p) => p.usd != null && p.usd > 0)
  const all = priced.reduce((a, p) => a + p.usd!, 0)
  if (all > 0) return { share: priced.reduce((a, p) => a + p.share * p.usd!, 0) / all, weighted: true }
  return { share: Math.max(...plans.map((p) => p.share)), weighted: false }
}
