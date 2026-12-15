// TEMPORARY (2026-12-11): how long the text check of server/changes.ts takes, to decide if it stays.
// One line for each look after a shell command, in DATA/perf/attribution.jsonl: the whole look (ms,
// with git status), and for each file it gave to the session, its path in the repository, its lines, the lines the version
// added, how many of those are not sure, and the time of the check (ms). tools/attribution-perf.mjs
// sums it up. Remove this file, its import in changes.ts and the tool when the decision is made.

import fs from 'node:fs'
import path from 'node:path'
import { DATA } from './store.ts'

export type Perf = { ts: number; sid: string; tool: string; ms: number; evLen: number; git?: boolean; checks: { file?: string; lines: number; added: number; unsure: number; ms: number }[] }

const FILE = path.join(DATA, 'perf', 'attribution.jsonl')
fs.mkdirSync(path.dirname(FILE), { recursive: true })

export function perf(p: Perf) {
  const r = (x: number) => Math.round(x * 100) / 100
  fs.appendFile(FILE, JSON.stringify({ ...p, ms: r(p.ms), checks: p.checks.map((c) => ({ ...c, ms: r(c.ms) })) }) + '\n', () => {})
}
