// Guides: the full rules for a part of Codinger (other sessions, artifacts, the board). The prompt
// has a short summary with the path of the guide, and the agent reads the guide before it first
// uses that part. A change to a guide is no change to the prompt, so it does not write the cache
// of the open sessions again.

import fs from 'node:fs'
import path from 'node:path'
import { DATA } from './store.ts'

const DIR = path.join(DATA, 'guides')
const written = new Map<string, string>()

// Writes the guide when its text changed, and returns its path.
export function guide(name: string, text: string): string {
  const file = path.join(DIR, `${name}.md`)
  if (written.get(file) === text) return file
  let now: string | null = null
  try { now = fs.readFileSync(file, 'utf8') } catch { /* not written yet */ }
  if (now !== text) {
    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(`${file}.tmp`, text)
    fs.renameSync(`${file}.tmp`, file)
  }
  written.set(file, text)
  return file
}
