import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import {
  focusWorkspace,
  forgetWorkspace,
  isTauri,
  listWorkspaces,
  onWorkspaceClaims,
  openWorkspaceWindow,
  switchWorkspace,
  type WorkspaceSection,
} from '@/shared/api'
import type { WorkspaceGroup, WorkspaceList } from '../model/workspace-list'

/**
 * The workspaces of the engines that the windows use. An open of a
 * workspace reads them again with the prefix `['engine', 'workspaces']`.
 */
export const workspaceSections = queryOptions({
  queryKey: ['engine', 'workspaces', 'sections'],
  queryFn: listWorkspaces,
})

function group(section: WorkspaceSection): WorkspaceGroup {
  return {
    engine: section.engine,
    current: section.current,
    error: section.error ?? undefined,
    entries: section.workspaces.map((row) => ({
      key: row.key,
      name: row.name,
      path: row.file ?? row.key,
      file: row.file !== null,
      terminals: row.terminals,
      drafts: row.drafts ?? undefined,
      window: row.window ?? undefined,
    })),
  }
}

/**
 * The list of the workspaces for the Workspaces view, the Switch workspace
 * list and the Welcome tab (`docs/architecture/workbench.md`, "Workspaces
 * view"). It reads the app core again when the window gets the focus, when
 * a window shows another workspace or closes, and when a terminal of this
 * window's engine starts or ends (`sessions` changes).
 *
 * @param openPath - Opens a path of this window's engine in this window.
 */
export function useEngineWorkspaces(
  openPath: (path: string) => void,
  sessions: unknown,
): WorkspaceList | undefined {
  const tauri = isTauri()
  const queryClient = useQueryClient()
  const sections = useQuery({ ...workspaceSections, enabled: tauri })
  const refresh = useCallback(
    () =>
      void queryClient.invalidateQueries({
        queryKey: workspaceSections.queryKey,
      }),
    [queryClient],
  )
  useEffect(
    () => (tauri ? onWorkspaceClaims(refresh) : undefined),
    [tauri, refresh],
  )
  useEffect(() => {
    if (tauri) refresh()
  }, [tauri, refresh, sessions])
  const data = sections.data
  return useMemo(
    () =>
      tauri
        ? {
            groups: data?.map(group) ?? [],
            refresh,
            switchTo: async (group, entry) => {
              if (entry.window === 'this') return
              // The list is late when that window closed since.
              if (entry.window === 'other') {
                if (!(await focusWorkspace(group.engine, entry.key))) refresh()
                return
              }
              if (group.current) return openPath(entry.path)
              await switchWorkspace(group.engine, entry.key, entry.path)
            },
            openInWindow: async (group, entry) => {
              await openWorkspaceWindow(group.engine, entry.key, entry.path)
            },
            forget: async (group, entry) => {
              await forgetWorkspace(group.engine, entry.key).finally(refresh)
            },
          }
        : undefined,
    [tauri, data, refresh, openPath],
  )
}
