#!/usr/bin/env node
// What share of your plan's usage limits a Claude Code run used, from its dollars
// at API prices. Codinger's meter (server/meter.ts) measures how far the limits
// move for each API dollar that all Claude Code conversations on this machine
// spend; this multiplies a run's dollars by that measure.
//
//   node tools/plan-share.mjs 0.37                       dollars at API prices
//   claude -p … --output-format json | node tools/plan-share.mjs -
//                                                        the run's JSON: total_cost_usd,
//                                                        or the costUSD of each model in modelUsage
//
// Prints one line of JSON:
//   {"usd":0.37,"sevenDay":0.00018,"fiveHour":null,"text":"about 0.018% of the weekly limit"}
// sevenDay and fiveHour are fractions (0.01 = 1%), null when the meter has no measure
// for that limit (a plan with no 5-hour limit has none). Codinger must run on
// CODINGER_URL (default http://127.0.0.1:4545); without it, the command exits with 1.
//
// A share is an estimate: it assumes the limits count each model's tokens at
// their API prices. A single run is far too small to measure on its own, because
// claude.ai reports the limits only in whole percents.

const BASE = process.env.CODINGER_URL ?? 'http://127.0.0.1:4545'
const arg = process.argv[2]
if (!arg || arg === '-h' || arg === '--help') {
  console.error('Usage: plan-share.mjs <dollars> | plan-share.mjs -   (reads the JSON of claude -p --output-format json)')
  process.exit(2)
}

let usd
if (arg === '-') {
  let s = ''
  for await (const c of process.stdin) s += c
  const j = JSON.parse(s)
  // A stream-json run gives an array of events: the result event has the totals.
  const r = Array.isArray(j) ? j.findLast((e) => e?.type === 'result') ?? {} : j
  usd = typeof r.total_cost_usd === 'number' ? r.total_cost_usd
    : Object.values(r.modelUsage ?? {}).reduce((n, m) => n + (m?.costUSD ?? 0), 0)
} else usd = Number(arg)
if (!Number.isFinite(usd) || usd < 0) { console.error(`Not an amount of dollars: ${arg}`); process.exit(2) }

let costs
try {
  const r = await fetch(`${BASE}/api/costs`, { signal: AbortSignal.timeout(15_000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  costs = await r.json()
} catch (e) {
  console.error(`Codinger does not answer on ${BASE}: ${e.message}`)
  process.exit(1)
}

const rate = costs.rate ?? {}
const share = (k) => typeof rate[k] === 'number' ? +(usd * rate[k]).toPrecision(3) : null
const out = { usd: +usd.toFixed(4), sevenDay: share('sevenDay'), fiveHour: share('fiveHour') }
const pct = (x) => `${+(x * 100).toPrecision(2)}%`
const parts = [out.fiveHour != null && `${pct(out.fiveHour)} of the 5-hour limit`, out.sevenDay != null && `${pct(out.sevenDay)} of the weekly limit`].filter(Boolean)
out.text = parts.length ? `about ${parts.join(' and ')}` : 'Codinger has no measure of the limits yet'
console.log(JSON.stringify(out))
