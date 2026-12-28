import { queryOptions } from '@tanstack/react-query'
import type { Notice } from './notices'
import { baseKeys } from './query-keys'
import { serverCommands, updateTitle } from './server-update'
import type {
  DeviceAccess,
  EngineList,
  LocalSharing,
  RemoteEngine,
} from '@/shared/api'
export type { EngineList, RemoteEngine } from '@/shared/api'

/**
 * The engines of the connection manager (`docs/architecture.md`, "Remote
 * access", "Connection manager").
 */
export interface EngineSource {
  access?: DeviceAccess
  /** What the local engine shares with the other devices. */
  sharing?: LocalSharing
  list: () => Promise<EngineList>
  certificate: () => Promise<string>
  /**
   * Adds a remote engine. Rejects, with the reason, an empty name, an
   * invalid address, or an invalid credential.
   */
  add: (name: string, address: string, token: string) => Promise<RemoteEngine>
  /**
   * Reads a saved credential again, for Pager and for the windows that use
   * the engine: a window on that engine connects to it again.
   */
  authorize: (id: string) => Promise<void>
  /** Removes a remote engine that the app does not use, with its drafts. */
  remove: (id: string) => Promise<void>
  /** The unsaved drafts that removing an engine deletes. Deletes nothing. */
  drafts?: (id: string) => Promise<number>
}

/**
 * The remote access of the local engine, which reads again while its
 * listener retries.
 */
export const localAccessQuery = (access: DeviceAccess | undefined) =>
  queryOptions({
    queryKey: baseKeys.localAccess,
    queryFn: () => access!.change({ action: 'read' }),
    enabled: !!access,
    refetchInterval: ({ state }) => (state.data?.retrying ? 2000 : false),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: Infinity,
  })

/** The count of the drafts that removing the engine `removing` deletes. */
export const engineDraftsQuery = (
  removing: string | null,
  drafts: EngineSource['drafts'],
) =>
  queryOptions({
    queryKey: baseKeys.engineDrafts(removing),
    queryFn: () => drafts!(removing!),
    enabled: !!removing && !!drafts,
    gcTime: 0,
    retry: false,
  })

/**
 * The notice of an engine list without its paired devices, because the app
 * core cannot read the trust file (`docs/architecture/peers.md`, "Direct
 * remote access"): the list keeps the saved engines, and the status bar
 * tells why the devices are not there.
 */
export function pairedDevicesNotice(
  list: EngineList | undefined,
): Notice | undefined {
  const message = list?.pairedProblem
  return message ? { source: 'Engine', message, level: 'state' } : undefined
}

/** The name of the engine that the app uses. */
export function currentEngineName(list: EngineList | undefined): string {
  return engineName(list, list?.current ?? null)
}

/**
 * The label and the description of the engine item of the status bar
 * (`docs/architecture/workbench.md`, "Workspaces view", rule 11): the engine of the
 * window with its release, or, while the active tab is a terminal of an
 * earlier engine, the release of that engine also in the label.
 */
export function engineStatus(
  name: string,
  windowVersion: string | undefined,
  terminalVersion: string | undefined,
  serverUpdate = false,
): { label: string; description: string } {
  const version = terminalVersion ?? windowVersion
  const description = version ? `Engine v${version}` : 'the engine of the app'
  return {
    label: terminalVersion ? `${name} · v${terminalVersion}` : name,
    description: serverUpdate
      ? [
          description,
          updateTitle,
          'Linux user service',
          ...serverCommands,
        ].join('\n')
      : description,
  }
}

/** The name of an engine of the connection manager, or of the local engine. */
export function engineName(
  list: EngineList | undefined,
  id: string | null,
): string {
  if (id === null) return 'Local engine'
  return list?.engines.find((engine) => engine.id === id)?.name ?? id
}
