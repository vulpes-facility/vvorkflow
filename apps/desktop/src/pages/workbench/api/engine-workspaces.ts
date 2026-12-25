import { useQuery, useQueryClient } from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  createEngineWorkspace,
  focusWorkspace,
  forgetWorkspace,
  isTauri,
  listEngineProjects,
  listWorkspaces,
  localSharing,
  onWorkspaceClaims,
  openEngineFolder,
  openWorkspaceWindow,
  startLocalEngine,
  switchWorkspace,
  type SharingAction,
  type SharingState,
  type WorkspaceSection,
} from '@/shared/api'
import { useLayout } from '../model/layout'
import type { WorkspaceGroup, WorkspaceList } from '../model/workspace-list'

const sectionsKey = ['engine', 'workspaces', 'sections'] as const
/** The same list as Settings > Engine reads. */
const sharingKey = ['local-sharing'] as const

function onVisibilityChange(refresh: () => void) {
  document.addEventListener('visibilitychange', refresh)
  return () => document.removeEventListener('visibilitychange', refresh)
}

function group(
  section: WorkspaceSection,
  sharing: SharingState | undefined,
): WorkspaceGroup {
  // Only the workspaces of the local engine have a status for the owner.
  const status = (key: string) =>
    section.engine === null
      ? sharing?.workspaces.find((workspace) => workspace.key === key)?.status
      : undefined
  return {
    engine: section.engine,
    current: section.current,
    stopped: section.stopped,
    error: section.error ?? undefined,
    settings: section.settings,
    entries: section.workspaces.map((row) => ({
      key: row.key,
      name: row.name,
      path: row.file ?? row.key,
      file: row.file !== null,
      terminals: row.terminals,
      drafts: row.drafts ?? undefined,
      window: row.window ?? undefined,
      sharing: status(row.key),
    })),
  }
}

/**
 * The list of the workspaces for the Workspaces view, the Switch workspace
 * list and the Welcome tab (`docs/architecture/workbench.md`, "Workspaces
 * view"). It reads the app core again when a window shows another workspace
 * or closes and when a terminal of this window's engine starts or ends
 * (`sessions` changes). Focus also refreshes the list of open windows
 * when the Workspaces view is closed.
 *
 * @param openPath - Opens a path of this window's engine in this window.
 */
export function useEngineWorkspaces(
  openPath: (path: string) => void,
  sessions: unknown,
): WorkspaceList | undefined {
  const tauri = isTauri()
  const queryClient = useQueryClient()
  const includeSaved = useLayout(
    (layout) => layout.sideBarOpen && layout.view === 'workspaces',
  )
  const visible = useSyncExternalStore(
    onVisibilityChange,
    () => !document.hidden,
  )
  // Welcome needs the windows even with the side bar closed. Keep the
  // expanded list separate so a late answer cannot replace that list.
  const sections = useQuery({
    queryKey: [...sectionsKey, includeSaved],
    queryFn: () => listWorkspaces(includeSaved),
    enabled: tauri && visible,
    refetchOnWindowFocus: !includeSaved,
    placeholderData: includeSaved ? (windows) => windows : undefined,
    gcTime: includeSaved ? 0 : undefined,
  })
  // What the other devices see follows the recent workspaces of the local
  // engine, so a change of the list reads it again too.
  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: sectionsKey })
    void queryClient.invalidateQueries({ queryKey: sharingKey })
  }, [queryClient])
  useEffect(
    () => (tauri ? onWorkspaceClaims(refresh) : undefined),
    [tauri, refresh],
  )
  useEffect(() => {
    if (tauri) refresh()
  }, [tauri, refresh, sessions])
  const data = sections.data
  // The local engine tells what the other devices see of its workspaces,
  // when it gave its list.
  const local = data?.some(
    (section) => section.engine === null && !section.error,
  )
  const sharing = useQuery({
    queryKey: sharingKey,
    queryFn: () => localSharing.change({ action: 'readSharing' }),
    enabled: tauri && visible && !!local,
    retry: false,
    refetchOnWindowFocus: false,
  })
  useEffect(
    () =>
      tauri
        ? localSharing.subscribe?.(
            () => void queryClient.invalidateQueries({ queryKey: sharingKey }),
          )
        : undefined,
    [tauri, queryClient],
  )
  const shared = sharing.data
  const change = useCallback(
    (action: SharingAction['action']) =>
      async (_group: WorkspaceGroup, entry: { key: string }) => {
        const next = await localSharing.change({
          action,
          key: entry.key,
        } as SharingAction)
        queryClient.setQueryData<SharingState>(sharingKey, next)
      },
    [queryClient],
  )
  return useMemo(
    () =>
      tauri
        ? {
            groups: data?.map((section) => group(section, shared)) ?? [],
            refresh,
            hide: change('hideWorkspace'),
            show: change('showWorkspace'),
            share: change('shareWorkspace'),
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
            // The list reads again before Start ends, so that its section
            // shows the engine that runs.
            start: async () => {
              try {
                await startLocalEngine()
              } finally {
                await queryClient.invalidateQueries({ queryKey: sectionsKey })
              }
            },
            create: (group, name) => createEngineWorkspace(group.engine, name),
            chooseFolder: async () => {
              const path = await open({ directory: true })
              return typeof path === 'string' ? path : undefined
            },
            folders: (group) => listEngineProjects(group.engine),
            openFolder: async (group, path) => {
              if (group.current) return openPath(path)
              await openEngineFolder(group.engine, path)
            },
          }
        : undefined,
    [tauri, data, shared, refresh, openPath, change, queryClient],
  )
}
