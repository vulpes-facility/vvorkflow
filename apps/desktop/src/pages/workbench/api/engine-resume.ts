import type { QueryClient } from '@tanstack/react-query'
import {
  EngineRequestError,
  enginesKey,
  enginesQuery,
  listEngines,
  listSessions,
  openFolder,
  resumeWorkspace,
  type EngineList,
  type Repository,
} from '@/shared/api'
import { engineId, errorText } from '@/shared/lib'
import type { ResumePort } from '../model/workspace-switch'
import { projectQuery } from './engine-explorer'
import { greeting, openEngineStream, sessionList } from './engine-stream'

type Project = Repository | EngineRequestError

/** Replace even a cached success when the peer no longer shares a root. */
function seed(
  cache: QueryClient,
  engine: string,
  path: string,
  result: Project,
) {
  const { queryKey } = projectQuery(engine, path)
  void cache.cancelQueries({ queryKey, exact: true }, { silent: true })
  if (result instanceof EngineRequestError) {
    cache.getQueryCache().build(cache, { queryKey }).setState({
      data: undefined,
      error: result,
      errorUpdatedAt: Date.now(),
      status: 'error',
      fetchStatus: 'idle',
    })
  } else cache.setQueryData(queryKey, result)
}

/** Only an explicit overflow marker permits a separate project read. */
async function deferred(path: string): Promise<Project> {
  try {
    return await openFolder(path)
  } catch (error) {
    return error instanceof EngineRequestError
      ? error
      : new EngineRequestError('invalidResponse', errorText(error))
  }
}

/** The stream, route, wire result and query cache stay behind the switch port. */
export function resumeOn(cache: QueryClient): ResumePort {
  return async (target, wanted) => {
    const generation = greeting.current()
    const catalog = await cache.ensureQueryData(enginesQuery(listEngines))
    const engine = engineId(catalog.current)
    const active = () =>
      wanted() &&
      generation === greeting.current() &&
      engine === engineId(cache.getQueryData<EngineList>(enginesKey)?.current)
    await openEngineStream()
    if (!active()) return
    const read = sessionList.capture()
    try {
      // A remote folder handed to this window by another router was
      // confirmed before startup. Only a fresh picker can approve it here.
      if (
        target.kind === 'path' &&
        catalog.current &&
        target.pickedFolderVersion === undefined
      )
        target = { kind: 'path', path: target.path }
      const { opened, sessions } = await resumeWorkspace(target)
      const listed = 'value' in sessions ? sessions.value : undefined
      const retry =
        'error' in sessions &&
        (sessions.error.code === 'tooLarge' ||
          sessions.error.code === 'unavailable')
      const paths = opened?.workspace.projects ?? []
      const entries =
        opened && 'entries' in opened.projects
          ? opened.projects.entries
          : undefined
      let projects: Project[] = []
      return {
        workspace: opened?.workspace,
        current: () => active() && read.current(),
        projects: async () => {
          projects = await Promise.all(
            paths.map((path, index) => {
              const result = entries?.[index]
              if (!result || 'deferred' in result) return deferred(path)
              if ('value' in result) return result.value
              return new EngineRequestError(
                result.error.code,
                result.error.message,
              )
            }),
          )
          return projects.map((value) =>
            value instanceof EngineRequestError ? undefined : value,
          )
        },
        sessions: () => listed && read.replay(listed),
        install: () => {
          projects.forEach((value, index) =>
            seed(cache, engine, paths[index], value),
          )
          if (listed) read.commit(listed)
        },
        close: read.close,
        retrySessions: retry
          ? async () => {
              if (!active()) return
              const later = sessionList.capture()
              try {
                const live = await listSessions()
                if (active()) return later.commit(live)
              } catch (error) {
                // A reconnect probes with a fresh list and owns its own notice.
                if (active() && later.current()) throw error
              } finally {
                later.close()
              }
            }
          : undefined,
      }
    } catch (error) {
      read.close()
      throw error
    }
  }
}
