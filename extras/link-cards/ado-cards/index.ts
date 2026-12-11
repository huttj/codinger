// An example extra: preview cards for Azure DevOps links (work items, pull requests and pipeline
// runs), with the user's own Azure CLI sign-in (az login). It is off until the user turns it on in
// Settings → Link previews. See extras/README.md for how an extra works.

import { execFile } from 'node:child_process'
import path from 'node:path'
import type { Extra, LinkPreview, PreviewField, Tone } from '../../../shared/linkpreview.ts'

const SEC = 1000, MIN = 60 * SEC, DAY = 24 * 60 * MIN
const cut = (s: string, n: number) => s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`


// A token from the Azure CLI's sign-in (az login), for the Azure DevOps API. It stays until it
// ends; when az has no sign-in, the server asks again after a minute.
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'
let token: { value: string | null; until: number } | null = null
let asking: Promise<string | null> | null = null

function adoToken(): Promise<string | null> {
  if (token && Date.now() < token.until) return Promise.resolve(token.value)
  asking ??= new Promise<string | null>((resolve) => {
    // A server that a GUI started can have a short PATH.
    const PATH = [process.env.PATH ?? '', '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter)
    execFile('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '-o', 'json'],
      { env: { ...process.env, PATH }, timeout: 20_000, windowsHide: true, shell: process.platform === 'win32' },
      (err, out) => {
        let value: string | null = null, until = Date.now() + 60_000
        try {
          if (!err) {
            const j = JSON.parse(String(out))
            value = j.accessToken ?? null
            const ends = j.expires_on ? j.expires_on * 1000 : Date.parse(j.expiresOn)
            if (value && ends) until = ends - 5 * 60_000
          }
        } catch { value = null }
        token = { value, until }
        asking = null
        resolve(value)
      })
  })
  return asking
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
    fields: [
      { label: 'State', text: f['System.State'] },
      { label: 'Assigned to', text: person(f['System.AssignedTo']) || 'Nobody' },
      { label: 'Changed', date: f['System.ChangedDate'], text: person(f['System.ChangedBy']) ? `by ${person(f['System.ChangedBy'])}` : undefined },
    ],
  }
}

const VOTES: Record<string, string> = { '10': 'approved', '5': 'approved with suggestions', '-5': 'waiting for author', '-10': 'rejected' }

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
  const checks: any[] = (ev?.value ?? []).filter((e: any) => e.status && e.status !== 'notApplicable' && (pr.status === 'active' || !waits(e)))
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
    { id: 'workitem', title: 'Work items', match: new RegExp(ADO + String.raw`_workitems/edit/(\d+)(?:[/?#]|$)`, 'i'), resolve: adoWorkItem, keep: '30 seconds; 10 minutes when closed' },
    { id: 'pr', title: 'Pull requests', match: new RegExp(ADO + String.raw`_git/([^/?#]+)/pullrequest/(\d+)(?:[/?#]|$)`, 'i'), resolve: adoPullRequest, keep: '15 seconds while active; a day when closed' },
    { id: 'build', title: 'Pipeline runs', match: new RegExp(ADO + String.raw`_build/results\?(?:[^#]*&)?buildId=(\d+)(?:[&#]|$)`, 'i'), resolve: adoBuild, keep: '15 seconds while it runs; a day when done' },
  ],
  prefetchHosts: ['dev.azure.com', 'visualstudio.com'],
  status: async () => await adoToken() ? null : 'Needs a sign-in with az login',
} satisfies Extra
