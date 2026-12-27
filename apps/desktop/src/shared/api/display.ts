import type { QueryClient } from '@tanstack/react-query'
import { inventory } from './agent-home'
import type { Bootstrap, EngineList, listAgents } from './engine'

// The generated schema checks the tagged union at the IPC boundary. Keep
// display values out of live queries, including successful empty answers.
interface Facts {
  engineVersion?: string | null
  buildLabel?: string | null
  protocol: number
}
interface Access {
  enabled: boolean
  managed: boolean
  peers: boolean
}
type Profiles = { name: string; default: boolean }[]
type Programs = Awaited<ReturnType<typeof listAgents>>

function allowed(catalog: EngineList, id: string | null) {
  return (
    id === null ||
    (catalog.remoteEnabled !== false &&
      !catalog.unavailableCredentials?.includes(id) &&
      catalog.engines.some((engine) => engine.id === id))
  )
}

export function seedEngineDisplay(cache: QueryClient, initial: Bootstrap) {
  const { engines, display } = initial
  for (const entry of display?.entries ?? []) {
    const id = entry.engine ?? null
    if (!allowed(engines, id)) continue
    const { kind, data } = entry.value
    switch (kind) {
      case 'facts':
      case 'profiles':
      case 'reachability':
        cache.setQueryData(['display', kind, id], data)
        break
      case 'access':
        if (id === null) cache.setQueryData(['display', 'access'], data)
        break
      case 'inventory': {
        if (id !== null || engines.current !== null) break
        // The UI supports only known harness commands.
        const home = inventory.safeParse(data)
        if (home.success) {
          cache.setQueryData(['display', 'inventory'], home.data)
          cache.setQueryData(['display', 'programs'], data.programs)
        }
      }
    }
  }
}

export function engineDisplay(cache: QueryClient, engine?: string | null) {
  const catalog = cache.getQueryData<EngineList>(['engines'])
  if (!catalog) return {}
  const id = engine === undefined ? catalog.current : engine
  if (!allowed(catalog, id)) return {}
  return {
    facts: cache.getQueryData<Facts>(['display', 'facts', id]),
    profiles: cache.getQueryData<Profiles>(['display', 'profiles', id]),
    reachability: cache.getQueryData<'online' | 'offline'>([
      'display',
      'reachability',
      id,
    ]),
  }
}

export function accessDisplay(cache: QueryClient) {
  return cache.getQueryData<Access>(['display', 'access'])
}

export function localInventory(cache: QueryClient, engine: string | undefined) {
  if (
    engine !== 'local' ||
    cache.getQueryData<EngineList>(['engines'])?.current !== null
  )
    return {}
  return {
    home: cache.getQueryData<ReturnType<typeof inventory.parse>>([
      'display',
      'inventory',
    ]),
    programs: cache.getQueryData<Programs>(['display', 'programs']),
  }
}
