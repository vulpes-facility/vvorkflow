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
  hello,
  isTauri,
  listProjects,
  type EngineList,
  type Project,
} from '@/shared/api'

/** Keep the open project dialog and version label while a new connection
 * answers. Only the new greeting can trigger an update notice. */
export function greetingQuery(generation: number) {
  return queryOptions({
    queryKey: ['engine', 'hello', generation],
    queryFn: async ({ client }) => {
      const welcome = await hello()
      const catalog = client.getQueryData<EngineList>(['engines'])
      if (catalog && greeting.current() === generation) {
        const { protocol, engineVersion, buildLabel } = welcome
        client.setQueryData(['display', 'facts', catalog.current], {
          protocol,
          engineVersion,
          buildLabel,
        })
      }
      return welcome
    },
    placeholderData: keepPreviousData,
    gcTime: 0,
    staleTime: Infinity,
  })
}

/**
 * The projects of the engine: it starts the connection with `hello`, then
 * lists the projects root, again each time the window gets the focus.
 *
 * @returns The projects in name order, the message of the engine when it
 *   did not start or cannot read the root, and, when the engine answers, the
 *   action that makes a project and lists the projects again. Outside Tauri,
 *   no projects and no action.
 */
export function useEngineProjects(): {
  projects: WelcomeProject[]
  engineError?: string
  engineVersion?: string
  engineRelease?: string
  engineProtocol?: number
  createProject?: (name: string) => Promise<Project>
} {
  const queryClient = useQueryClient()
  const generation = useSyncExternalStore(greeting.subscribe, greeting.current)
  const welcome = useQuery({
    ...greetingQuery(generation),
    enabled: isTauri(),
  })
  const live = welcome.isSuccess && !welcome.isPlaceholderData
  const facts = welcome.data ?? engineDisplay(queryClient).facts
  const listed = useQuery({
    queryKey: ['engine', 'projects'],
    queryFn: listProjects,
    enabled: live,
  })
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
    createProject: live
      ? async (name) => {
          const project = await createProject(name)
          void queryClient.invalidateQueries({
            queryKey: ['engine', 'projects'],
          })
          return project
        }
      : undefined,
  }
}
