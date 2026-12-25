// End-to-end encryption through the hub: the setting, and what the pages hear of it
// (docs/hub-encryption-design.md). The protocol is in noise.ts, pairing.ts and tunnel.ts.

// The address on a machine that takes encrypted connections (tunnel.ts).
export const TUNNEL_PATH = '/_e2e'

// off: nothing is encrypted end to end. enabled: paired browsers and machines are; others work without
// it. required: this machine refuses what is not.
export type E2eLevel = 'off' | 'enabled' | 'required'
export const LEVELS: { value: E2eLevel; label: string }[] = [
  { value: 'off', label: 'Off' }, { value: 'enabled', label: 'Enabled' }, { value: 'required', label: 'Required for everything' },
]

// Who is at the other end of a pairing. id: a machine's id on the hub (shared/remote.ts), for its sharing settings.
export type PeerInfo = { kind: 'web' | 'machine'; name: string; id?: string }
// A paired browser or machine. pub: its public key, base64. via: the machine that told this one of it.
export type Device = PeerInfo & { pub: string; added: number; seen?: number; via?: string }

// Pairing on the side you trust already: open until a time, and then the code of who asks.
export type HostPairing = { until: number; code?: string; guest?: PeerInfo; answered?: boolean; problem?: string }
// Pairing on the side that asks (a machine; a browser keeps its own: web/src/e2e.ts).
export type GuestPairing = { machine: string; code?: string; answered?: boolean; problem?: string; done?: boolean }

// How this machine reaches another one of yours. failed: it is paired, but no encrypted connection
// can be made; nothing goes until it works or you say to go on without.
export type LinkState = { lock: 'locked' | 'open' | 'failed'; problem?: string }

// For the pages that may see it: this machine's own page, and pages with an encrypted connection.
export type E2eState = {
  level: E2eLevel; name: string; pub: string
  devices: Device[]; host?: HostPairing; guest?: GuestPairing
  links: Record<string, LinkState>
}
// For every page: in the hello.
export type E2eNote = { level: E2eLevel; encrypted: boolean }

const text = (x: unknown, n: number) => String(x ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, n)
export function cleanInfo(x: unknown): PeerInfo {
  const v = (x ?? {}) as Partial<PeerInfo>, kind = v.kind === 'machine' ? 'machine' : 'web'
  return { kind, name: text(v.name, 60) || (kind === 'web' ? 'A browser' : 'A machine'), ...(kind === 'machine' && /^[\w-]{1,64}$/.test(String(v.id ?? '')) ? { id: String(v.id) } : {}) }
}
export const isPub = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(x)
