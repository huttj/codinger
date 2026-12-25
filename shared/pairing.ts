// Pairing: the 6-digit code that you compare on two pages (docs/hub-encryption-design.md, section 4).
//
// After an XX handshake (shared/noise.ts), each side has the other's public key, but not yet proof
// that the key is not of somebody in between. That person would have a different handshake hash with
// each side. The code comes from the hash and one random value of each side, so the codes differ.
//
// A 6-digit code alone could be searched for: try keys until both codes agree. So, as in Bluetooth's
// numeric comparison, the machine first sends a commitment to its value, then the browser sends its
// own, then the machine shows its value. Nobody can choose a value after seeing the other one, and
// a person in between has one chance in 1,000,000 for each try.
//
// The order of the messages, all inside the XX channel: commit (machine), nonce (browser), reveal (machine).

import { sameBytes, sha256, type Bytes } from './noise.ts'

const enc = new TextEncoder()
const SIZE = 32
const commitment = (hash: Bytes, nonce: Bytes) => sha256(enc.encode('codinger pairing commit 1\0'), hash, nonce)
async function codeOf(hash: Bytes, machine: Bytes, browser: Bytes): Promise<string> {
  const d = await sha256(enc.encode('codinger pairing code 1\0'), hash, machine, browser)
  return String(new DataView(d.buffer).getBigUint64(0) % 1_000_000n).padStart(6, '0')
}
const random = (): Bytes => crypto.getRandomValues(new Uint8Array(SIZE))
const check = (b: Bytes, what: string) => { if (b.length !== SIZE) throw new Error(`Pairing failed: a bad ${what}`) }

// The machine's side (the responder of the handshake).
export async function pairMachine(hash: Bytes): Promise<{ commit: Bytes; answer(browser: Bytes): Promise<{ reveal: Bytes; code: string }> }> {
  const mine = random()
  let used = false
  return {
    commit: await commitment(hash, mine),
    async answer(browser) {
      if (used) throw new Error('Pairing failed: a second value')
      used = true
      check(browser, 'value')
      return { reveal: mine, code: await codeOf(hash, mine, browser) }
    },
  }
}

// The browser's side (the initiator): its value goes only after the commitment came.
export function pairBrowser(hash: Bytes, commit: Bytes): { nonce: Bytes; finish(reveal: Bytes): Promise<string> } {
  check(commit, 'commitment')
  const mine = random()
  return {
    nonce: mine,
    async finish(reveal) {
      check(reveal, 'value')
      if (!sameBytes(await commitment(hash, reveal), commit)) throw new Error('Pairing failed: the machine\'s value does not match its commitment')
      return await codeOf(hash, reveal, mine)
    },
  }
}

export const showCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`
