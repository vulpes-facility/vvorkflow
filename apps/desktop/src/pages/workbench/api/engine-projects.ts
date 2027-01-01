import {
  keepPreviousData,
  queryOptions,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { greeting } from './engine-stream'
import type { WelcomeProject } from '../ui/welcome/welcome'
import {
  createProject,
  engineDisplay,
  enginesKey,
  hello,
  isTauri,
  listAgents,
  listProjects,
  rememberFacts,
  type EngineList,
  type Permission,
  type Project,
} from '@/shared/api'
import { agentProgramsQuery } from '../model/harnesses'
import { engineKeys } from '../model/query-keys'

/** Keep the open project dialog and version label while a new connection
 * answers. Only the new greeting can trigger an update notice. */
export function greetingQuery(engine: string, generation: number) {
  return queryOptions({
    queryKey: engineKeys.hello(engine, generation),
    queryFn: async ({ client }) => {
      const welcome = await hello()
      const catalog = client.getQueryData<EngineList>(enginesKey)
      if (catalog && greeting.current() === generation) {
        const { protocol, engineVersion, buildLabel } = welcome
        rememberFacts(catalog.current, { protocol, engineVersion, buildLabel })
        // A remote window has no local readings. Only the live grant can
        // authorize its program list. This never starts a provider.
        if (catalog.current && welcome.permissions?.includes('terminal')) {
          void client.prefetchQuery(agentProgramsQuery(engine, listAgents))
        }
      }
      return welcome
    },
    placeholderData: keepPreviousData,
    gcTime: 0,
    staleTime: Infinity,
  })
}

/** The projects in the projects root of the engine `engine`. */
export const projectsQuery = (engine: string) =>
  queryOptions({
    queryKey: engineKeys.projects(engine),
    queryFn: listProjects,
  })

/**
 * The projects of the engine: it starts the connection with `hello`, then
 * lists the projects root, again each time the window gets the focus.
 *
 * @returns The projects in name order, the message of the engine when it
 *   did not start or cannot read the root, and, when the engine answers, the
 *   action that makes a project and lists the projects again. Outside Tauri,
 *   no projects and no action.
 */
export function useEngineProjects(engine: string): {
  projects: WelcomeProject[]
  engineError?: string
  engineVersion?: string
  engineRelease?: string
  engineProtocol?: number
  enginePermissions?: Permission[] | null
  createProject?: (name: string) => Promise<Project>
} {
  const queryClient = useQueryClient()
  const generation = useSyncExternalStore(greeting.subscribe, greeting.current)
  const welcome = useQuery({
    ...greetingQuery(engine, generation),
    enabled: isTauri(),
  })
  const live = welcome.isSuccess && !welcome.isPlaceholderData
  const facts = welcome.data ?? engineDisplay(queryClient).facts
  const listed = useQuery({ ...projectsQuery(engine), enabled: live })
  const error = welcome.error ?? listed.error
  return {
    projects: (listed.data ?? []).map(({ path, name, git }) => ({
      id: path,
      name,
      git,
    })),
    engineError: error?.message,
    engineRelease: live ? (welcome.data.engineVersion ?? undefined) : undefined,
    engineVersion: facts?.buildLabel ?? facts?.engineVersion ?? undefined,
    engineProtocol: facts?.protocol,
    enginePermissions: live ? (welcome.data.permissions ?? null) : undefined,
    createProject: live
      ? async (name) => {
          const project = await createProject(name)
          void queryClient.invalidateQueries({
            queryKey: engineKeys.projects(engine),
          })
          return project
        }
      : undefined,
  }
}
