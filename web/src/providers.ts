// The agent CLIs of each machine (GET /api/providers), asked for once per machine and kept,
// for parts of the page that need an agent's models or thinking levels outside New Session.

import { useSyncExternalStore } from 'react'
import type { ProviderInfo } from '../../shared/providers.ts'
import { api } from './store.ts'

const lists = new Map<string, ProviderInfo[]>()
const asked = new Set<string>()
const subs = new Set<() => void>()
let version = 0

function ask(machine: string) {
  if (asked.has(machine)) return
  asked.add(machine)
  void api<ProviderInfo[]>('/api/providers', 'GET', undefined, machine).then((r) => {
    if (!Array.isArray(r)) return
    lists.set(machine, r)
    version++
    for (const f of subs) f()
  }).catch(() => { asked.delete(machine) })
}

export function useProviders(machine: string): ProviderInfo[] | undefined {
  useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => version)
  ask(machine)
  return lists.get(machine)
}
