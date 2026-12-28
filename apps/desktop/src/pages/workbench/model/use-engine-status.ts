import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { enginesKey, enginesQuery } from '@/shared/api'
import { aboutQuery, type AppAbout } from './about'
import { engineName, type EngineSource } from './engines'
import { baseKeys } from './query-keys'
import { serverUpdateAvailable } from './server-update'

/** What the window knows of its engine, besides the list of the engines. */
export interface EngineFacts {
  /** The numeric release that the active engine reported in hello. */
  release?: string
  /** The facts of the app, with its version. */
  about?: () => Promise<AppAbout>
  /** The window restores its connection to the engine. */
  reconnecting?: boolean
}

/**
 * The engines of the connection manager and the active one: whether the
 * window uses the engine of this computer, and whether the remote engine
 * that it uses is older than the app. A change of the access of the
 * devices reads the list again.
 */
export function useEngineStatus(
  engines: EngineSource | undefined,
  { release, about, reconnecting }: EngineFacts,
) {
  const queryCache = useQueryClient()
  useEffect(
    () =>
      engines?.access?.subscribe?.(() => {
        void queryCache.invalidateQueries({ queryKey: enginesKey })
        void queryCache.invalidateQueries({ queryKey: baseKeys.localAccess })
      }),
    [engines, queryCache],
  )
  const engineList = useQuery({
    ...enginesQuery(() => engines!.list()),
    enabled: engines !== undefined,
  })
  // Wait for the engine list before offering actions on this computer.
  const local = !engines || engineList.data?.current === null
  const remote = engineList.data?.current
  const app = useQuery({
    ...aboutQuery(about),
    enabled: !!remote && !!about && !!release,
  })
  const serverUpdate =
    !reconnecting &&
    !engineList.isError &&
    serverUpdateAvailable(remote, release, app.data?.version)
  const nameOfEngine = useCallback(
    (id: string | null) => engineName(engineList.data, id),
    [engineList.data],
  )
  return { engineList, local, remote, serverUpdate, nameOfEngine }
}
