// Local apps: one port of a machine that a session asks to open to you, for example a page at
// localhost:4620 (docs/hub-encryption-design.md, section 7; server/apps.ts).

// What became of it. asked: it waits for your Open; no: you said no; closed: it was open.
export type AppState = 'asked' | 'open' | 'no' | 'closed'
// id: random, and never used again: its web address on the hub is app-<id>.<the hub's domain>.
// write: requests other than GET and HEAD go through. program: what listens on the port.
// encryptedOnly: through the hub, only for connections that are encrypted end to end.
// why: why it closed, when you did not close it.
// replaces: the id of the app that this one takes the place of at your Open, for example with another start
// command; that one is then replaced.
// off: its program did not run when Codinger looked last. stop: you stopped it; end: it ended.
// task: the Codinger task that ran its start command last. startedAs: the program that the task put on the
// port, which may use it as "program" may. adopt: the task started, and its program is not known yet.
// starred: when you starred it. A newer request for the same app that you open takes the star over.
// archived: when you archived it. It is closed then, and the Artifacts page lists it only in archive mode.
export type LocalApp = {
  id: string; ts: number; port: number; name: string; reason: string; state: AppState
  write?: boolean; encryptedOnly?: boolean; program?: string; why?: string
  start?: AppStart; startedAs?: string; task?: string; adopt?: boolean; off?: 'stop' | 'end'; replaces?: string; replaced?: boolean; archived?: number; starred?: number
}
// If two apps of one machine are the same app, so one entry in the list: the same folder and start command.
// The port does not count. An older app can have no start command: then, the same port, in one session or
// with the same name.
export const sameApp = (a: LocalApp, b: LocalApp, oneSession: boolean) =>
  a.start && b.start ? a.start.command === b.start.command && a.start.cwd === b.start.cwd : a.port === b.port && (oneSession || a.name === b.name)
// If you can open a closed app again: not when a newer run of it is in its session, or another app replaced it.
export const canReopen = (apps: LocalApp[] | undefined, a: LocalApp) => a.state === 'closed' && !a.replaced && !apps?.some((x) => x !== a && sameApp(x, a, true) && (x.state === 'open' || (x.state === 'closed' && x.ts > a.ts)))
// How to start the app when it does not run: a command that you allow with your Open. It never changes for
// an app; another command is another open_app. The page asks only for "start", and never gives a command.
export type AppStart = { command: string; cwd: string }
// If something listens on the app's port, and the last run of its start command. tail: the end of that
// run's log, after it ended.
export type AppStatus = { running: boolean; task?: { id: string; started: number; ended?: number; code?: number | null; stopped?: boolean; tail?: string } }
export const APP_ID = /^[a-z0-9]{12}$/
// The path of an app on its machine's own server, which only server/remote.ts may use.
export const APP_PATH = '/api/app/'
// In place of an app's id there: the machine's artifacts, for another machine's own page (server/apps.ts,
// doorTo). It is no APP_ID, so no app's host on the hub can name it.
export const ARTIFACTS_DOOR = '_artifacts'
// An error of Codinger's own on an app's address. An app may parse each answer as JSON with no look at the
// status: plain text makes that fail, and the start of the text, which the browser's message quotes, says
// who wrote it. As JSON it would pass for the app's own data.
export const appError = (message: string) => ({ headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-codinger-error': '1' }, body: `Codinger: ${message}` })
// The id in a host name, "app-<id>.…".
export const appOfHost = (host: string) => /^app-([a-z0-9]{12})\./.exec(host)?.[1]
