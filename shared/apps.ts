// Local apps: one port of a machine that a session asks to open to you, for example a page at
// localhost:4620 (docs/hub-encryption-design.md, section 7; server/apps.ts).

// What became of it. asked: it waits for your Open; no: you said no; closed: it was open.
export type AppState = 'asked' | 'open' | 'no' | 'closed'
// id: random, and never used again: its web address on the hub is app-<id>.<the hub's domain>.
// write: requests other than GET and HEAD go through. program: what listens on the port.
// encryptedOnly: through the hub, only for connections that are encrypted end to end.
// why: why it closed, when you did not close it.
export type LocalApp = {
  id: string; ts: number; port: number; name: string; reason: string; state: AppState
  write?: boolean; encryptedOnly?: boolean; program?: string; why?: string
}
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
