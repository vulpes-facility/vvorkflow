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
  hello,
  isTauri,
  listProjects,
  type Project,
} from '@/shared/api'

/** Keep the open project dialog and version label while a new connection
 * answers. Only the new greeting can trigger an update notice. */
export function greetingQuery(generation: number) {
  return queryOptions({
    queryKey: ['engine', 'hello', generation],
    queryFn: hello,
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
  const listed = useQuery({
    queryKey: ['engine', 'projects'],
    queryFn: listProjects,
    enabled: welcome.isSuccess,
  })
  const error = welcome.error ?? listed.error
  return {
    projects: (listed.data ?? []).map(({ path, name, git }) => ({
      id: path,
      name,
      git,
    })),
    engineError: error?.message,
    engineRelease:
      welcome.isSuccess && !welcome.isPlaceholderData
        ? (welcome.data.engineVersion ?? undefined)
        : undefined,
    engineVersion:
      welcome.data?.buildLabel ?? welcome.data?.engineVersion ?? undefined,
    engineProtocol: welcome.data?.protocol,
    createProject: welcome.isSuccess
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
