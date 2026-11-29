// Once a day, look for new model versions on Anthropic's models page, so the
// New Session dialog lists a version released after this build. The page also
// names old models; only a version newer than the newest built-in one is taken,
// so a retired model does not come back.

import { isNewer, MODEL_ID, newestBuiltIn, parseModel } from '../shared/models.ts'
import { addModels, foundModels } from './store.ts'

const PAGE = 'https://platform.claude.com/docs/en/about-claude/models/overview.md'
const DAY = 86_400_000

async function check() {
  if (Date.now() - (foundModels().checkedAt ?? 0) < DAY) return
  try {
    const r = await fetch(PAGE, { headers: { 'user-agent': 'codinger/1.0' }, signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return
    const ids = ((await r.text()).match(/claude-[a-z]+-\d{1,2}(?:-\d)?\b/g) ?? []).filter((id) => {
      if (!MODEL_ID.test(id)) return false
      const { family, version } = parseModel(id)
      const built = newestBuiltIn(family)
      return !!version && !!built && isNewer(version, built)
    })
    addModels(ids, true)
  } catch { /* offline: the next tick tries again */ }
}

export function startModelCheck() {
  void check()
  setInterval(() => void check(), 3_600_000).unref()
}
