// An example extra: preview cards for Azure DevOps links (work items, pull requests and pipeline
// runs), with the user's own Azure CLI sign-in (az login). It is off until the user turns it on in
// Settings → Link previews. See extras/README.md for how an extra works.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Extra, LinkHandler, LinkPreview, PreviewField, PreviewMore, Tone } from '../../../shared/linkpreview.ts'

const SEC = 1000, MIN = 60 * SEC, DAY = 24 * 60 * MIN
const cut = (s: string, n: number) => s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`


// A token from the Azure CLI's sign-in (az login), for the Azure DevOps API. It stays until it
// ends; when az gives none, the server asks again after a minute, or after 5 seconds when the user
// must sign in (signIn), so that the cards come soon after the sign-in.
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'
let signIn: string | null = null   // the command that signs in, when az says that it needs one
let token: { value: string | null; until: number } | null = null
let asking: Promise<string | null> | null = null

function adoToken(): Promise<string | null> {
  if (token && Date.now() < token.until) return Promise.resolve(token.value)
  asking ??= new Promise<string | null>((resolve) => {
    // A server that a GUI started can have a short PATH.
    const PATH = [process.env.PATH ?? '', '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter)
    execFile('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '-o', 'json'],
      { env: { ...process.env, PATH }, timeout: 20_000, windowsHide: true, shell: process.platform === 'win32' },
      (err, out, stderr) => {
        let value: string | null = null, until = Date.now() + 60_000
        try {
          if (!err) {
            const j = JSON.parse(String(out))
            value = j.accessToken ?? null
            const ends = j.expires_on ? j.expires_on * 1000 : Date.parse(j.expiresOn)
            if (value && ends) until = ends - 5 * 60_000
          }
        } catch { value = null }
        signIn = value ? null : signInCommand(String(stderr))
        if (signIn) until = Date.now() + 5 * SEC
        token = { value, until }
        asking = null
        resolve(value)
      })
  })
  return asking
}

// The command that signs in, from what az printed, or null when it failed for another reason (no
// network, az not installed). A sign-in that ended needs the tenant that az names, and the scope.
function signInCommand(stderr: string): string | null {
  if (!/\baz login\b/.test(stderr)) return null
  const tenant = /--tenant\s+"?([\w.-]+)/.exec(stderr)?.[1]
  return tenant ? `az login --tenant ${tenant} --scope ${ADO_RESOURCE}/.default` : 'az login'
}
// The card of a link; with no Azure sign-in, a card that asks for it.
const orSignIn = (head: (m: RegExpExecArray) => string, resolve: LinkHandler['resolve']): LinkHandler['resolve'] => async (m, url) => {
  if (!await adoToken() && signIn) return { keep: 5 * SEC, head: head(m), title: 'Sign in to Azure to see this preview', signIn, fields: [] }
  return resolve(m, url)
}

async function ado(base: string, api: string): Promise<any> {
  const t = await adoToken()
  if (!t) return null
  const r = await fetch(`${base}/_apis/${api}`, { headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  // An expired or refused token: ask az again next time.
  if (r.status === 401 || r.status === 203) token = null
  if (!r.ok || !r.headers.get('content-type')?.includes('json')) return null
  return r.json()
}

// The base URL of the project, from the parts of the link: org (dev.azure.com or visualstudio.com) and project.
const adoBase = (m: RegExpExecArray) => `https://dev.azure.com/${m[1] ?? m[2]}/${m[3]}`
const person = (p: any): string => p?.displayName ?? p?.uniqueName ?? ''

async function adoWorkItem(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const id = m[4]
  const fields = ['System.WorkItemType', 'System.Title', 'System.State', 'System.AssignedTo', 'System.ChangedDate', 'System.ChangedBy']
  const w = await ado(adoBase(m), `wit/workitems/${id}?fields=${fields.join(',')}&api-version=7.1`)
  const f = w?.fields
  if (!f) return null
  const closed = ['Closed', 'Done', 'Removed', 'Resolved'].includes(f['System.State'])
  return {
    keep: closed ? 10 * MIN : 30 * SEC,
    head: `${f['System.WorkItemType'] ?? 'Work item'} ${id}`,
    title: f['System.Title'] ?? '',
    more: Object.keys(settings().repos ?? {}).length ? ['Pull requests', 'Environments'] : ['Pull requests'],
    fields: [
      { label: 'State', text: f['System.State'] },
      { label: 'Assigned to', text: person(f['System.AssignedTo']) || 'Nobody' },
      { label: 'Changed', date: f['System.ChangedDate'], text: person(f['System.ChangedBy']) ? `by ${person(f['System.ChangedBy'])}` : undefined },
    ],
  }
}

// The settings of this extra, in ~/.codinger/extras/ado-cards.json (optional). For each repository
// (by name): a short label, and the environments to check for its merged pull requests, in order.
// An environment is an Azure DevOps environment (its id: its last deploy that succeeded gives the
// commit), or a URL of a JSON file whose "build" is the deployed commit (for example /build.json).
//   { "repos": { "My-Repo": { "label": "App", "environments": [{ "name": "dev", "environment": 148 },
//     { "name": "prd", "buildJson": "https://app.example/build.json" }] } } }
type EnvSetting = { name: string; environment?: number; buildJson?: string }
type Settings = { repos?: Record<string, { label?: string; environments?: EnvSetting[] }> }
const SETTINGS = path.join(process.env.CODINGER_HOME ?? path.join(os.homedir(), '.codinger'), 'extras', 'ado-cards.json')
function settings(): Settings {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) } catch { return {} }
}

// A value for a time: the same request in that time gets the same promise.
const memo = new Map<string, { p: Promise<any>; until: number }>()
function remember<T>(key: string, ms: number, get: () => Promise<T>): Promise<T> {
  const hit = memo.get(key)
  if (hit && Date.now() < hit.until) return hit.p
  if (memo.size > 5000) memo.clear()
  const p = get().catch(() => null as T)
  memo.set(key, { p, until: Date.now() + ms })
  return p
}

// The commit that an environment runs now, or null.
function deployedCommit(base: string, env: EnvSetting): Promise<string | null> {
  if (env.environment != null) return remember(`env ${base} ${env.environment}`, MIN, async () => {
    const recs = await ado(base, `distributedtask/environments/${env.environment}/environmentdeploymentrecords?top=10&api-version=7.1`)
    const last = (recs?.value ?? []).filter((r: any) => r.result === 'succeeded' && r.owner?.id)
      .sort((a: any, b: any) => String(b.finishTime).localeCompare(String(a.finishTime)))[0]
    if (!last) return null
    const b = await remember(`build ${base} ${last.owner.id}`, DAY, () => ado(base, `build/builds/${last.owner.id}?api-version=7.1`))
    return b?.sourceVersion ?? null
  })
  if (env.buildJson) return remember(`json ${env.buildJson}`, MIN, async () => {
    const r = await fetch(env.buildJson!, { headers: { 'user-agent': 'link-preview/1.0', accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    const j = r.ok ? await r.json() : null
    return typeof j?.build === 'string' ? j.build : null
  })
  return Promise.resolve(null)
}

// Whether the commit deployed holds the commit sha (the merge of a PR): their common commit is sha.
// null: not known.
function holds(base: string, repo: string, sha: string, deployed: string): Promise<boolean | null> {
  if (sha === deployed) return Promise.resolve(true)
  return remember(`holds ${repo} ${sha} ${deployed}`, DAY, async () => {
    const d = await ado(base, `git/repositories/${repo}/diffs/commits?baseVersion=${sha}&baseVersionType=commit&targetVersion=${deployed}&targetVersionType=commit&$top=1&api-version=7.1`)
    return d?.commonCommit ? d.commonCommit === sha : null
  })
}

// The pull requests linked to a work item and to its child tasks, with the environments that run
// each merged one (settings), and the environments that run all of them.
async function adoWorkItemMore(m: RegExpExecArray, _url: string): Promise<PreviewMore | null> {
  const base = adoBase(m), id = m[4]
  const w = await ado(base, `wit/workitems/${id}?$expand=relations&api-version=7.1`)
  if (!w?.id) return null
  const rels = (x: any): any[] => x?.relations ?? []
  const children = rels(w).filter((r) => r.rel === 'System.LinkTypes.Hierarchy-Forward').map((r) => String(r.url).split('/').pop()).slice(0, 200)
  const kids = children.length ? (await ado(base, `wit/workitems?ids=${children.join(',')}&$expand=relations&api-version=7.1`))?.value ?? [] : []
  // vstfs:///Git/PullRequestId/<project>%2F<repository>%2F<id>
  const links = new Map<string, { repo: string; pr: string }>()
  for (const r of [w, ...kids].flatMap(rels)) {
    const p = /^vstfs:\/\/\/Git\/PullRequestId\/(.+)$/i.exec(String(r.url ?? ''))?.[1]
    const [, repo, pr] = p ? decodeURIComponent(p).split('/') : []
    if (repo && pr) links.set(pr, { repo, pr })
  }
  const prs = (await Promise.all([...links.values()].map((l) => ado(base, `git/repositories/${l.repo}/pullrequests/${l.pr}?api-version=7.1`))))
    .filter((pr) => pr?.pullRequestId).sort((a, b) => a.pullRequestId - b.pullRequestId)
  if (!prs.length) return { keep: MIN, fields: [{ label: 'Pull requests', text: 'None' }] }
  const repos = settings().repos ?? {}
  // For each PR: the environments of its repository, and for each whether it runs the PR's merge.
  const rows = await Promise.all(prs.map(async (pr) => {
    const name = pr.repository?.name ?? ''
    const envs = repos[name]?.environments ?? []
    const merge = pr.status === 'completed' ? pr.lastMergeCommit?.commitId : null
    const states = merge ? await Promise.all(envs.map(async (e) => {
      const deployed = await deployedCommit(base, e)
      return { name: e.name, in: deployed ? await holds(base, pr.repository.id, merge, deployed) : null }
    })) : []
    return { pr, label: repos[name]?.label ?? name, merge, states }
  }))
  // The label of the repository only when the PRs are in more than one.
  const oneRepo = new Set(rows.map((r) => r.label)).size === 1
  const lines = rows.map(({ pr, label, merge, states }) => {
    const status = pr.isDraft && pr.status === 'active' ? 'draft' : String(pr.status ?? '')
    const target = String(pr.targetRefName ?? '').replace(/^refs\/heads\//, '')
    const where = states.filter((e) => e.in).map((e) => e.name)
    // A merged PR with environments: where it runs says that it is merged.
    const state = merge && states.length ? (where.length ? `in ${where.join(', ')}` : 'merged, not deployed') : status
    const tone: Tone | undefined = pr.status === 'abandoned' ? 'muted' : states.length && where.length === states.length ? 'ok' : undefined
    const repo = oneRepo ? '' : ` ${label}`
    return { text: `${pr.pullRequestId}${repo} → ${target} · ${state}`, tone }
  })
  const fields: PreviewField[] = [{ label: 'Pull requests', lines }]
  // For each environment, how many of the merged PRs it runs; environments with the same count on one line.
  const merged = rows.filter((r) => r.merge && r.states.length)
  if (merged.length) {
    const n = merged.length
    const names = [...new Set(merged.flatMap((r) => r.states.map((e) => e.name)))]
    const count = (name: string, v: boolean | null) => merged.filter((r) => r.states.some((e) => e.name === name && e.in === v)).length
    const groups = new Map<string, string[]>()
    for (const name of names) {
      const k = count(name, true), unknown = count(name, null)
      const key = unknown ? 'unknown' : k === n ? 'all' : k === 0 ? 'none' : String(k)
      groups.set(key, [...groups.get(key) ?? [], name])
    }
    const done = !rows.some((r) => r.pr.status === 'active')
    const out: { text: string; tone?: Tone }[] = []
    for (const [key, envs] of groups) {
      const list = envs.join(', ')
      if (key === 'all') out.unshift({ text: `In ${list}`, tone: done && groups.size === 1 ? 'ok' : undefined })
      else if (key === 'none') out.push({ text: `Not in ${list}`, tone: 'muted' })
      else if (key === 'unknown') out.push({ text: `Not known for ${list}`, tone: 'warn' })
      else out.push({ text: `${key} of ${n} merged PRs in ${list}` })
    }
    fields.push({ label: 'Environments', lines: out })
  }
  return { keep: MIN, fields }
}

const VOTES: Record<string, string> = { '10': 'approved', '5': 'approved with suggestions', '-5': 'waiting for author', '-10': 'rejected' }

// The policy type "Require a merge strategy". Azure rejects it until someone chooses the merge type,
// when they complete the PR or set auto-complete. Its own page does not show that as a failure.
const MERGE_STRATEGY = 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab'

async function adoPullRequest(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const base = adoBase(m), id = m[5]
  const pr = await ado(base, `git/pullrequests/${id}?api-version=7.1`)
  if (!pr?.pullRequestId) return null
  const status = pr.isDraft && pr.status === 'active' ? 'Draft' : String(pr.status ?? '').replace(/^./, (c) => c.toUpperCase())
  const out: PreviewField[] = [
    { label: 'Status', text: status, tone: pr.status === 'completed' ? 'ok' : pr.status === 'abandoned' ? 'bad' : undefined },
    { label: 'Author', text: person(pr.createdBy) },
    { label: 'Target', text: String(pr.targetRefName ?? '').replace(/^refs\/heads\//, '') },
  ]
  // Reviewers: each vote on its own line; the ones with no vote as a count. Groups show only with a vote.
  const rs: any[] = pr.reviewers ?? []
  const voted = rs.filter((r) => r.vote && VOTES[r.vote]).sort((a, b) => b.vote - a.vote)
  const none = rs.filter((r) => !r.vote && !r.isContainer).length
  const lines = [...voted.map((r) => `${person(r)}: ${VOTES[r.vote]}`), ...(none ? [`${none} with no vote`] : [])]
  out.push({ label: 'Reviewers', text: lines.join('\n') || 'None', tone: voted.some((r) => r.vote < 0) ? 'bad' : undefined })
  // Checks: the branch policies of the PR (builds, statuses, required reviewers).
  const project = pr.repository?.project?.id
  const ev = project ? await ado(base, `policy/evaluations?artifactId=${encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${project}/${id}`)}&api-version=7.1-preview.1`) : null
  // A closed PR waits for nothing: a check that still waits there does not show.
  const waits = (e: any) => e.status === 'running' || e.status === 'queued'
  const noStrategyYet = (e: any) => e.configuration?.type?.id === MERGE_STRATEGY && e.status === 'rejected' && !pr.completionOptions?.mergeStrategy
  const checks: any[] = (ev?.value ?? []).filter((e: any) => e.status && e.status !== 'notApplicable' && !noStrategyYet(e) && (pr.status === 'active' || !waits(e)))
  if (checks.length) {
    const name = (e: any) => e.configuration?.settings?.displayName ?? e.configuration?.type?.displayName ?? 'Check'
    const failed = checks.filter((e) => e.status === 'rejected' || e.status === 'broken')
    const running = checks.filter(waits)
    const passed = checks.length - failed.length - running.length
    const lines = [
      ...(failed.length ? [{ text: `${failed.length} failed: ${failed.map(name).join(', ')}`, tone: 'bad' as const }] : []),
      ...(running.length ? [{ text: `${running.length} waiting: ${running.map(name).join(', ')}`, tone: 'warn' as const }] : []),
      ...(passed ? [{ text: `${passed} passed`, tone: 'ok' as const }] : []),
    ]
    out.push({ label: 'Checks', lines })
  }
  if (pr.closedDate && pr.status !== 'active') out.push({ label: status, date: pr.closedDate })
  else if (pr.creationDate) out.push({ label: 'Opened', date: pr.creationDate })
  return { keep: pr.status === 'active' ? 15 * SEC : DAY, head: `Pull request ${id} · ${pr.repository?.name ?? decodeURIComponent(m[4])}`, title: pr.title ?? '', fields: out }
}

const RESULTS: Record<string, [string, Tone]> = {
  succeeded: ['Succeeded', 'ok'], partiallySucceeded: ['Partly succeeded', 'warn'], failed: ['Failed', 'bad'], canceled: ['Canceled', 'warn'],
}

// A pipeline run: its result, branch, the commit or PR that started it, and its stages.
async function adoBuild(m: RegExpExecArray, _url: string): Promise<LinkPreview | null> {
  const base = adoBase(m), id = m[4]
  const [b, tl] = await Promise.all([ado(base, `build/builds/${id}?api-version=7.1`), ado(base, `build/builds/${id}/timeline?api-version=7.1`)])
  if (!b?.id) return null
  const t = b.triggerInfo ?? {}
  const done = b.status === 'completed'
  const [status, tone] = done ? RESULTS[b.result] ?? [String(b.result ?? 'Completed'), undefined]
    : b.status === 'inProgress' ? ['Running', 'warn' as Tone] : b.status === 'notStarted' ? ['Queued', undefined] : [String(b.status ?? ''), undefined]
  const branch = String(b.sourceBranch ?? '').replace(/^refs\/heads\//, '').replace(/^refs\/pull\/(\d+)\/merge$/, 'PR $1')
  const out: PreviewField[] = [
    { label: 'Status', text: status, tone },
    { label: 'Branch', text: branch },
    { label: 'Requested for', text: person(b.requestedFor) },
  ]
  // Stages in their order: the ones that failed, run or wait by name; the others as counts.
  const stages: any[] = (tl?.records ?? []).filter((r: any) => r.type === 'Stage').sort((x: any, y: any) => (x.order ?? 0) - (y.order ?? 0))
  if (stages.length) {
    const by = (f: (r: any) => boolean) => stages.filter(f).map((r) => r.name)
    const failed = by((r) => r.result === 'failed' || r.result === 'canceled')
    const running = by((r) => r.state === 'inProgress')
    const waiting = by((r) => r.state === 'pending' && !done)
    const passed = by((r) => r.result === 'succeeded' || r.result === 'succeededWithIssues').length
    const skipped = by((r) => r.result === 'skipped').length
    const lines = [
      ...(failed.length ? [{ text: `${failed.length} failed: ${failed.join(', ')}`, tone: 'bad' as const }] : []),
      ...(running.length ? [{ text: `${running.length} running: ${running.join(', ')}`, tone: 'warn' as const }] : []),
      ...(waiting.length ? [{ text: `${waiting.length} waiting: ${waiting.join(', ')}` }] : []),
      ...(passed ? [{ text: `${passed} passed`, tone: 'ok' as const }] : []),
      ...(skipped ? [{ text: `${skipped} skipped` }] : []),
    ]
    out.push({ label: 'Stages', lines })
  }
  if (b.finishTime) out.push({ label: 'Finished', date: b.finishTime })
  else if (b.startTime) out.push({ label: 'Started', date: b.startTime })
  else if (b.queueTime) out.push({ label: 'Queued', date: b.queueTime })
  const title = t['ci.message'] ?? (t['pr.number'] ? `Pull request ${t['pr.number']}` : '')
  return { keep: done ? DAY : 15 * SEC, head: `Run ${b.buildNumber ?? id} · ${b.definition?.name ?? 'Pipeline'}`, title: cut(String(title).split('\n')[0], 200) || (b.definition?.name ?? `Run ${id}`), fields: out }
}


// Azure DevOps: https://dev.azure.com/<org>/<project>/… or https://<org>.visualstudio.com/<project>/…
// In each match: m[1] or m[2] the organization, m[3] the project, then the parts of the kind.
const ADO = String.raw`^https://(?:dev\.azure\.com/([^/?#]+)|([\w-]+)\.visualstudio\.com)/([^/?#]+)/`

export default {
  linkHandlers: [
    { id: 'workitem', title: 'Work items', match: new RegExp(ADO + String.raw`_workitems/edit/(\d+)(?:[/?#]|$)`, 'i'), resolve: orSignIn((m) => `Work item ${m[4]}`, adoWorkItem), more: adoWorkItemMore, keep: '30 seconds; 10 minutes when closed' },
    { id: 'pr', title: 'Pull requests', match: new RegExp(ADO + String.raw`_git/([^/?#]+)/pullrequest/(\d+)(?:[/?#]|$)`, 'i'), resolve: orSignIn((m) => `Pull request ${m[5]} · ${decodeURIComponent(m[4])}`, adoPullRequest), keep: '15 seconds while active; a day when closed' },
    { id: 'build', title: 'Pipeline runs', match: new RegExp(ADO + String.raw`_build/results\?(?:[^#]*&)?buildId=(\d+)(?:[&#]|$)`, 'i'), resolve: orSignIn((m) => `Run ${m[4]}`, adoBuild), keep: '15 seconds while it runs; a day when done' },
  ],
  prefetchHosts: ['dev.azure.com', 'visualstudio.com'],
  status: async () => await adoToken() ? null : 'Needs a sign-in with az login',
} satisfies Extra
