import type { DeviceAccess } from '@/shared/api'
/** A remote engine that the user added. Its token stays in the app core. */
export interface RemoteEngine {
  id: string
  name: string
  /** A direct wss:// address or a loopback port. */
  address: string
}

/** The remote engines, and the one that the app uses: `null` for the local engine. */
export interface EngineList {
  engines: RemoteEngine[]
  current: string | null
}

/**
 * The engines of the connection manager (`docs/architecture.md`, "Remote
 * access", "Connection manager").
 */
export interface EngineSource {
  access?: DeviceAccess
  list: () => Promise<EngineList>
  certificate: () => Promise<string>
  /**
   * Adds a remote engine. Rejects, with the reason, an empty name, an
   * invalid address, or an invalid credential.
   */
  add: (name: string, address: string, token: string) => Promise<RemoteEngine>
  /** Removes a remote engine that the app does not use. */
  remove: (id: string) => Promise<void>
  /**
   * Picks the engine of the app, `null` for the local engine. The app starts
   * again on it, so the promise of the app does not resolve.
   */
  pick: (id: string | null) => Promise<void>
}

/** The name of the engine that the app uses. */
export function currentEngineName(list: EngineList | undefined): string {
  const current = list?.engines.find((engine) => engine.id === list.current)
  return current?.name ?? 'Local engine'
}
