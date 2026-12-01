// The hub for remote access (remote/, a Cloudflare Worker with one owner). A machine reaches
// the hub at the address in Settings → Remote access, else CODINGER_REMOTE_HUB, else DEFAULT_HUB
// (server/remote.ts). Anyone can deploy a hub of their own: remote/README.md.

// The maintainer's hub.
export const DEFAULT_HUB = 'https://web.codinger.app'
// The maintainer's hub at its workers.dev address: the same Worker, for networks where
// web.codinger.app does not resolve.
export const DEFAULT_HUB_ALT = 'https://codinger-web.huttj.workers.dev'

export const isDefaultHub = (hub: string) => hub === DEFAULT_HUB || hub === DEFAULT_HUB_ALT

// The host of a hub's address: "web.codinger.app".
export const hubHost = (hub: string) => hub.replace(/^https?:\/\//, '').replace(/\/.*$/, '')

// The hub's name in text: its host, and "web.codinger.app" for both addresses of the maintainer's hub.
export const hubName = (hub: string) => isDefaultHub(hub) ? hubHost(DEFAULT_HUB) : hubHost(hub)

// The origins of the hub's page, which frames artifacts (server/artifacts.ts): the hub's address,
// and web.codinger.app too when the machine reaches the maintainer's hub at its workers.dev address.
export const hubOrigins = (hub: string) => isDefaultHub(hub) && hub !== DEFAULT_HUB ? [DEFAULT_HUB, hub] : [hub]
