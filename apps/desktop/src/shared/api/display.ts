import type { QueryClient } from '@tanstack/react-query'
import { createStore } from '../lib/state/emitter'
import { engineId } from '../lib/state/query-scope'
import { inventory } from './agent-home'
import type { Bootstrap, EngineList, listAgents } from './engine'
import { enginesKey } from './queries'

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
type Inventory = ReturnType<typeof inventory.parse>

/**
 * The display values of the page (`docs/architecture/workbench.md`, "First
 * render of a desktop window"), which no live query reads. The values of an
 * engine are under its id in the query keys, with `local` for the local
 * engine.
 */
interface DisplayValues {
  /** The last workspace rows and sharing list of the base, with the claims of the windows. */
  workspaces?: Pick<Bootstrap, 'display' | 'overlays'>
  facts: ReadonlyMap<string, Facts>
  profiles: ReadonlyMap<string, Profiles>
  reachability: ReadonlyMap<string, 'online' | 'offline'>
  access?: Access
  inventory?: Inventory
  programs?: Programs
}

const none: DisplayValues = {
  facts: new Map(),
  profiles: new Map(),
  reachability: new Map(),
}

const display = createStore(none)

function allowed(catalog: EngineList, id: string | null) {
  return (
    id === null ||
    (catalog.remoteEnabled !== false &&
      !catalog.unavailableCredentials?.includes(id) &&
      catalog.engines.some((engine) => engine.id === id))
  )
}

/** Takes the display values of the bootstrap of the page, in place of the earlier ones. */
export function seedDisplay(initial: Bootstrap) {
  const { engines, display: values, overlays } = initial
  if (!values) {
    display.set(none)
    return
  }
  const facts = new Map<string, Facts>()
  const profiles = new Map<string, Profiles>()
  const reachability = new Map<string, 'online' | 'offline'>()
  const next: DisplayValues = {
    workspaces: { display: values, overlays },
    facts,
    profiles,
    reachability,
  }
  for (const entry of values.entries) {
    const id = entry.engine ?? null
    if (!allowed(engines, id)) continue
    const { kind, data } = entry.value
    switch (kind) {
      case 'facts':
        facts.set(engineId(id), data)
        break
      case 'profiles':
        profiles.set(engineId(id), data)
        break
      case 'reachability':
        reachability.set(engineId(id), data)
        break
      case 'access':
        if (id === null) next.access = data
        break
      case 'inventory': {
        if (id !== null || engines.current !== null) break
        // The UI supports only known harness commands.
        const home = inventory.safeParse(data)
        if (home.success) {
          next.inventory = home.data
          next.programs = data.programs
        }
      }
    }
  }
  // A new window often opens Explorer first and has no saved inventory.
  // Keep these display rows separate from live program paths and queries.
  if (engines.current === null && values.usage?.length) {
    const reports = values.usage
    next.programs = next.programs
      ? next.programs.map((program) => ({
          ...program,
          usage: reports.find(({ agent }) => agent === program.command),
        }))
      : reports.map((usage) => ({ command: usage.agent, usage }))
  }
  display.set(next)
}

/** Keeps the facts of the last greeting of an engine of the catalog. */
export function rememberFacts(engine: string | null, facts: Facts) {
  display.set((last) => ({
    ...last,
    facts: new Map(last.facts).set(engineId(engine), facts),
  }))
}

type Snapshot = Bootstrap['display']

/**
 * The display values of an engine. `latest` is a newer snapshot of the app
 * core, such as the summaries of the engines, whose values come first.
 */
export function engineDisplay(
  cache: QueryClient,
  engine?: string | null,
  latest?: Snapshot,
) {
  const catalog = cache.getQueryData<EngineList>(enginesKey)
  if (!catalog) return {}
  const id = engine === undefined ? catalog.current : engine
  if (!allowed(catalog, id)) return {}
  const { facts, profiles, reachability } = display.get()
  const entries = latest?.entries.filter(
    (entry) => (entry.engine ?? null) === id,
  )
  return {
    facts:
      entries?.find((entry) => entry.value.kind === 'facts')?.value.data ??
      facts.get(engineId(id)),
    profiles: profiles.get(engineId(id)),
    reachability:
      entries?.find((entry) => entry.value.kind === 'reachability')?.value
        .data ?? reachability.get(engineId(id)),
  }
}

export function accessDisplay(latest?: Snapshot) {
  return (
    latest?.entries.find(
      (entry) => entry.engine == null && entry.value.kind === 'access',
    )?.value.data ?? display.get().access
  )
}

/** The last workspace rows and sharing list of the base. */
export function workspacesDisplay() {
  return display.get().workspaces
}

export function localInventory(cache: QueryClient, engine: string | undefined) {
  if (
    engine !== 'local' ||
    cache.getQueryData<EngineList>(enginesKey)?.current !== null
  )
    return {}
  const { inventory, programs } = display.get()
  return { home: inventory, programs }
}
