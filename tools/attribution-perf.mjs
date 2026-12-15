#!/usr/bin/env node
// TEMPORARY: sums up DATA/perf/attribution.jsonl (server/attribperf.ts): how long the text check of
// server/changes.ts takes after shell commands, next to the whole look it is part of.
// Usage: node tools/attribution-perf.mjs [path]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const file = process.argv[2] ?? path.join(process.env.CODINGER_HOME ?? path.join(os.homedir(), '.codinger'), 'perf', 'attribution.jsonl')
const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) : []
if (!rows.length) { console.log(`No data in ${file} yet.`); process.exit(0) }
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0 }
const f = (x) => `${x.toFixed(2)} ms`
const looks = rows.map((r) => r.ms)
const checks = rows.flatMap((r) => r.checks)
const per = rows.map((r) => r.checks.reduce((t, c) => t + c.ms, 0))
const sum = (xs) => xs.reduce((t, x) => t + x, 0)
console.log(`${rows.length} shell commands from ${new Date(rows[0].ts).toLocaleString()} to ${new Date(rows.at(-1).ts).toLocaleString()}, ${new Set(rows.map((r) => r.sid)).size} sessions`)
console.log(`Whole look (git status, reads, check):  p50 ${f(q(looks, .5))}  p95 ${f(q(looks, .95))}  max ${f(Math.max(...looks))}`)
console.log(`Text check, all files of one command:   p50 ${f(q(per, .5))}  p95 ${f(q(per, .95))}  max ${f(Math.max(...per))}`)
console.log(`Text check, one file:                   p50 ${f(q(checks.map((c) => c.ms), .5))}  p95 ${f(q(checks.map((c) => c.ms), .95))}  max ${f(Math.max(0, ...checks.map((c) => c.ms)))}  (${checks.length} files)`)
console.log(`Share of the look that is the check:    ${(100 * sum(per) / Math.max(1e-9, sum(looks))).toFixed(1)}%`)
console.log(`Lines added: ${sum(checks.map((c) => c.added))}; not sure: ${sum(checks.map((c) => c.unsure))} (${checks.filter((c) => c.unsure).length} files with any)`)
const slow = [...checks].sort((a, b) => b.ms - a.ms).slice(0, 5)
console.log('Slowest checks:', slow.map((c) => `${f(c.ms)} (${c.file ?? '?'}: ${c.lines} lines, ${c.added} added)`).join('; '))
const most = checks.filter((c) => c.unsure).sort((a, b) => b.unsure - a.unsure).slice(0, 8)
if (most.length) console.log('Most lines not sure:', most.map((c) => `${c.unsure} of ${c.added} (${c.file ?? '?'})`).join('; '))
