// Links that show a preview card when the pointer is on them (web/src/linkpreview.ts), and the
// card's content, which the server makes (server/linkpreview.ts). Each kind of link has one
// pattern here and one resolver on the server; a new kind adds both.

export type Tone = 'ok' | 'warn' | 'bad'
// One row of the card: a label and its text. A date shows as a time ago ("3h ago"), then the text.
// Lines show one under the other, each in its own tone.
export type PreviewField = { label: string; text?: string; date?: string; tone?: Tone; lines?: { text: string; tone?: Tone }[] }
export type LinkPreview = {
  head: string             // small, above the title: "Bug 713824", "Pull request 62817 · repo", a site's name
  title: string
  text?: string            // a page's description, or the start of its main text
  image?: string           // a page's own preview image (og:image), an https URL
  fields: PreviewField[]
}

// What the cards show (Settings): nothing, text only, the image and the title, or both.
export type PreviewMode = 'off' | 'text' | 'image' | 'both'
export const PREVIEW_MODES: [PreviewMode, string][] = [['both', 'Text and image'], ['text', 'Text'], ['image', 'Image and title'], ['off', 'Off']]
// The hosts whose cards the page gets in advance, before the pointer is on a link. Other links
// get their card only on hover: a plain fetch of some links does an action (a one-time sign-in
// link, an unsubscribe link).
export const PREFETCH_HOSTS = ['dev.azure.com', 'visualstudio.com', 'github.com']
export const onHosts = (url: string, hosts: string[]) => {
  try { const h = new URL(url).hostname; return hosts.some((x) => h === x || h.endsWith(`.${x}`)) } catch { return false }
}

// Azure DevOps: https://dev.azure.com/<org>/<project>/… or https://<org>.visualstudio.com/<project>/…
const ADO = String.raw`^https://(?:dev\.azure\.com/([^/?#]+)|([\w-]+)\.visualstudio\.com)/([^/?#]+)/`
export const LINK_KINDS = {
  'ado-workitem': new RegExp(ADO + String.raw`_workitems/edit/(\d+)(?:[/?#]|$)`, 'i'),
  'ado-pr': new RegExp(ADO + String.raw`_git/([^/?#]+)/pullrequest/(\d+)(?:[/?#]|$)`, 'i'),
  'ado-build': new RegExp(ADO + String.raw`_build/results\?(?:[^#]*&)?buildId=(\d+)(?:[&#]|$)`, 'i'),
  // Any other web page: its title, description and image. Last: the kinds above go first.
  page: /^https?:\/\/[^/?#\s]+/i,
} as const
export type LinkKind = keyof typeof LINK_KINDS

// The kind of link at a URL, if it has a preview.
export function linkKind(url: string): LinkKind | null {
  for (const [k, re] of Object.entries(LINK_KINDS)) if (re.test(url)) return k as LinkKind
  return null
}
