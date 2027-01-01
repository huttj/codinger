// Links that show a preview card when the pointer is on them (web/src/linkpreview.ts), and the
// card's content, which the server makes (server/linkpreview.ts). Core Codinger makes the card of
// any web page. An extra (extras/README.md) adds handlers for links of its own kind.

export type Tone = 'ok' | 'warn' | 'bad' | 'muted'   // muted: text that only says a state ("Loading…")
// One row of the card: a label and its text. A date shows as a time ago ("3h ago"), then the text.
// Lines show one under the other, each in its own tone.
export type PreviewField = { label: string; text?: string; date?: string; tone?: Tone; lines?: { text: string; tone?: Tone }[] }
export type LinkPreview = {
  head: string             // small, above the title: "Bug 713824", "Pull request 62817 · repo", a site's name
  title: string
  text?: string            // a page's description, or the start of its main text
  image?: string           // a page's own preview image (og:image), an https URL
  avatar?: string          // the author's picture, small and round next to the head and the title, an https URL
  fields: PreviewField[]
  keep?: number            // how long the card stays current, in ms: a handler sets it from the state (a running build: short)
  signIn?: string          // the card's data needs a sign-in: the command that does it ("az login"); the card shows a button that runs it in Terminal
  more?: string[]          // the labels of rows that load only when the card shows (LinkHandler.more): "Pull requests"
}
// The rows that load only when the card shows: data that costs too much to get for each link in a message.
export type PreviewMore = { fields: PreviewField[]; keep?: number }
// A card (or its rows that load later) as the server sends it: at, when it got the data; keep, how long it stays current then.
export type Reply<T> = { preview: T | null; at: number; keep: number }
export type PreviewReply = Reply<LinkPreview>

// A handler of an extra: the links it matches, and the card it makes for one.
export type LinkHandler = {
  id: string               // unique in its extra: "build"
  title: string            // for Settings: "Pipeline runs"
  match: RegExp            // the links it takes; the first handler that matches makes the card
  resolve(m: RegExpExecArray, url: string): Promise<LinkPreview | null>
  // The rows that load when the card shows, not in advance: the card that resolve made names their labels in more.
  more?(m: RegExpExecArray, url: string): Promise<PreviewMore | null>
  keep?: string            // for Settings: how long a card stays current, in words
}
// What the index.ts of an extra exports as default.
export type Extra = {
  linkHandlers?: LinkHandler[]
  // The data of a post on X, in the form of X's embed service (mediaDetails, user), or null: the
  // server asks for it when that service does not answer the server (server/xvideo.ts, server/linkpreview.ts).
  xPost?(id: string): Promise<unknown>
  prefetchHosts?: string[] // hosts whose cards the page gets in advance while the extra is on
  status?(): Promise<string | null>   // for Settings: what the extra needs and does not have ("Needs az login"); null when ready
}
// An extra as Settings shows it.
export type ExtraInfo = {
  id: string; title: string; description: string
  dir: string              // its folder
  source: 'codinger' | 'user'   // extras/link-cards/ in Codinger's folder (examples), or ~/.codinger/extras/link-cards/ (the user's own)
  on: boolean
  error?: string           // it did not load
  status?: string | null
  handlers: { id: string; title: string; keep?: string }[]
  prefetchHosts: string[]
}

// What the cards show (Settings): nothing, text only, the image and the title, or both.
export type PreviewMode = 'off' | 'text' | 'image' | 'both'
export const PREVIEW_MODES: [PreviewMode, string][] = [['both', 'Text and image'], ['text', 'Text'], ['image', 'Image and title'], ['off', 'Off']]
// The hosts whose cards the page gets in advance, before the pointer is on a link. Other links
// get their card only on hover: a plain fetch of some links does an action (a one-time sign-in
// link, an unsubscribe link).
export const PREFETCH_HOSTS = ['github.com']
export const onHosts = (url: string, hosts: string[]) => {
  try { const h = new URL(url).hostname; return hosts.some((x) => h === x || h.endsWith(`.${x}`)) } catch { return false }
}

// The links that can have a card: web pages. Extras take some of them (server/extras.ts); the
// other ones get the card of a web page.
export const isPreviewLink = (url: string) => /^https?:\/\/[^/?#\s]+/i.test(url)
