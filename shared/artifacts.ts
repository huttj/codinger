// Artifacts: small HTML pages over data that agents make (server/artifacts.ts).
// The shape is Prolifica's, so one can be published there as it is.

// A tool call that wrote an artifact's files, or showed it: where in which session.
// tool: the tool call's id; v: the version of the artifact it left; show: a show_artifact call;
// ws: the workspace the session was in then (shared/workspaces.ts); turn: the seq of the message
// that started the turn the call is in (the changes of one turn make one version).
export type ArtifactTouch = { sid: string; seq: number; ts: number; tool?: string; v?: number; show?: boolean; ws?: string; turn?: number }

// What the work on an artifact cost, from its sessions' transcripts (server/artifactcost.ts): in
// dollars at API prices and in tokens, in total and for each version (version number → cost).
export type ArtifactCost = { usd: number; tokens: number; versions: Record<number, { usd: number; tokens: number }> }

export type Artifact = {
  name: string            // its folder under ~/.codinger/artifacts
  title: string
  description?: string
  mtime: number           // the latest change to any of its files
  created?: ArtifactTouch // the first tool call Codinger saw write it
  edits: ArtifactTouch[]  // every one since, oldest first (the last 100)
  // The workspace it shows in, that of the session that made it (makerOf); none: main. A machine with an
  // older Codinger can send more than one.
  workspaces?: string[]
  published?: ArtifactPublished
  encryptedOnly?: boolean // it goes only through connections that are encrypted end to end (server/e2etool.ts)
  locked?: boolean        // this caller has none, so it gets the name only
  starred?: number        // when the user starred it
  protected?: number      // when the user locked it: it cannot be published to Prolifica
  archived?: number       // when the user archived it: the Artifacts page lists it only in archive mode
  latest?: number         // its newest version
  versions?: { n: number; at: number; note?: string }[]   // every version kept, oldest first; note: what it changed
  cost?: ArtifactCost      // what the work on it cost, once Codinger has read its sessions' transcripts
  error?: string          // its artifact.json could not be read
  isle?: string           // the isle it is ("isle" in artifact.json), while it is not published from here yet
  publishing?: ArtifactPublishing
}

// The tool call that made an artifact, whose session says the workspace it is in: the first that wrote it,
// or, if none did (a script wrote it), the first that showed it.
export const makerOf = (a: Pick<Artifact, 'created' | 'edits'>): ArtifactTouch | undefined => a.created ?? a.edits.find((t) => !t.show) ?? a.edits[0]

// A publish to Prolifica that runs, or ended and was not closed yet: the step it does now,
// as n of the steps it has. done: what it made; error: why it stopped.
export type ArtifactPublishing = {
  at: number; step: string; n: number; of: number
  done?: { version: number; url: string; madePublic: string[] }
  error?: string
}

// data: what each data file was when it went up (sha256), its dataset id and path there.
// local: the artifact's own version that went up; history: every publish, oldest first
// (version: the page's version on Prolifica; local: the artifact's version it was; data: the dataset ids it shows).
export type ArtifactPublished = {
  id: string; url: string; version: number; at: number; mtime: number
  visibility: Visibility; data: Record<string, { sha: string; id: string; path?: string; source?: true; said?: string; from?: string[] }>
  local?: number; history?: { version: number; local: number; at: number; data?: string[] }[]
}
export type Visibility = 'public' | 'unlisted' | 'private'

// What the preview pane of a session shows: an artifact, or a page a dev server serves.
// v: one of its versions; without, the artifact as it is now.
export type PreviewTarget = { artifact: string; v?: number } | { url: string } | { app: string }   // app: a local app's id (shared/apps.ts)

// The Prolifica account Codinger publishes with, once connected.
export type ProlificaState = { handle: string | null; origin: string } | null
