import {
  useQuery,
  useQueryClient,
  focusManager,
  skipToken,
} from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  useState,
  useLayoutEffect,
  useRef,
} from 'react'
import {
  createEngineWorkspace,
  focusWorkspace,
  forgetWorkspace,
  isTauri,
  browseEngineFolder,
  type PickedFolder,
  listWorkspaces,
  readSurfaceDisplay,
  listEngines,
  localSharing,
  onWorkspaceClaims,
  focusEngineFolder,
  openEngineFolder,
  openWorkspaceWindow,
  switchWorkspace,
  type SharingAction,
  type SharingState,
} from '@/shared/api'
import {
  WorkspaceDisplay,
  shownGroups,
  sharingDisplay,
  workspaceSources,
} from '../model/workspace-display'
import { useLayout } from '../model/layout'
import { sharingKey, shareStatuses } from '../model/sharing'
import { workspaceName } from '../model/switch-progress'
import {
  forgetBlocked,
  freshEntry,
  remoteFolderSource,
  switchToRow,
  type RunSwitch,
  type WorkspaceAction,
  type WorkspaceGroup,
  type WorkspaceList,
} from '../model/workspace-list'

function onVisibilityChange(refresh: () => void) {
  document.addEventListener('visibilitychange', refresh)
  return () => document.removeEventListener('visibilitychange', refresh)
}

/**
 * The group of the local engine with what the other devices see of each of
 * its workspaces; only the workspaces of the local engine have a status.
 */
function withSharing(local: WorkspaceGroup, sharing: SharingState) {
  return {
    ...local,
    entries: local.entries.map((entry) => ({
      ...entry,
      sharing: sharing.workspaces.find(({ key }) => key === entry.key)?.status,
    })),
  }
}

export function useEngineWorkspaces(
  openPath: (path: string, picked?: PickedFolder) => Promise<void>,
  sessions: unknown,
  runSwitch: RunSwitch,
  currentFolder?: string,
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
  // Only the visible workbench and explicitly opened lists can start reads.
  const catalog = useQuery({
    queryKey: ['engines'],
    queryFn: listEngines,
    enabled: tauri,
  }).data
  const [display] = useState(
    () => new WorkspaceDisplay(queryClient.getQueryData(['display'])),
  )
  const rows = useSyncExternalStore(display.subscribe, display.snapshot)
  const changeNumber = useQuery<number>({
    queryKey: ['workspace-change'],
    queryFn: skipToken,
  }).data
  const refresh = useCallback(() => {
    if (catalog && visible)
      display.invalidate(
        workspaceSources(catalog, includeSaved),
        listWorkspaces,
      )
  }, [catalog, display, includeSaved, visible])
  useLayoutEffect(() => {
    if (!tauri || !catalog || !visible) return
    display.open(catalog, includeSaved, listWorkspaces)
    let active = true
    if (includeSaved) {
      void readSurfaceDisplay('workspaces')
        .then((last) => {
          if (active && last) display.seed(last)
        })
        .catch(() => undefined)
    }
    return () => {
      active = false
      display.close()
    }
  }, [catalog, display, includeSaved, tauri, visible])
  useEffect(() => {
    if (!tauri) return
    return onWorkspaceClaims(() => {
      void queryClient.invalidateQueries({ queryKey: ['engines'] })
      refresh()
    })
  }, [tauri, queryClient, refresh])
  useEffect(() => {
    if (tauri)
      return focusManager.subscribe((focused) => {
        if (focused) refresh()
      })
  }, [tauri, refresh])
  const previous = useRef({ sessions, changeNumber })
  useEffect(() => {
    if (
      tauri &&
      (sessions !== previous.current.sessions ||
        changeNumber !== previous.current.changeNumber)
    )
      refresh()
    previous.current = { sessions, changeNumber }
  }, [tauri, refresh, sessions, changeNumber])
  const reread = useCallback(() => {
    if (catalog && visible)
      display.refresh(workspaceSources(catalog, true), listWorkspaces)
    void queryClient.invalidateQueries({ queryKey: sharingKey })
  }, [catalog, visible, queryClient, display])
  const groups = useMemo(
    () => (catalog ? shownGroups(catalog, rows) : []),
    [rows, catalog],
  )
  const sharing = useQuery({
    queryKey: sharingKey,
    queryFn: () => localSharing.change({ action: 'readSharing' }),
    enabled: tauri && includeSaved && visible,
    retry: false,
    refetchOnWindowFocus: true,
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
  const seeded = sharingDisplay(queryClient.getQueryData(['display']))
  const shared = useMemo(
    () => sharing.data ?? (seeded && { workspaces: seeded, problem: null }),
    [sharing.data, seeded],
  )
  const answer = display.freshAnswer
  const fresh = useCallback(
    (action: WorkspaceAction): WorkspaceAction =>
      async (shown, row) => {
        const latest = await freshEntry(shown, row, answer)
        await action(latest.group, latest.entry)
      },
    [answer],
  )
  const change = useCallback(
    (action: SharingAction['action']) =>
      fresh(async (_group, entry) => {
        const live = queryClient
          .getQueryCache()
          .find<SharingState>({ queryKey: sharingKey })
        const sharing =
          live?.state.fetchStatus === 'fetching'
            ? await live.promise
            : live?.state.status === 'success'
              ? live.state.data
              : undefined
        const row = sharing?.workspaces.find((row) => row.key === entry.key)
        if (
          !row ||
          sharing?.problem ||
          shareStatuses[row.status].change !== action
        )
          throw new Error(
            'The sharing state changed. Check the workspace and try again.',
          )
        const next = await localSharing.change({
          action,
          key: entry.key,
        } as SharingAction)
        queryClient.setQueryData<SharingState>(sharingKey, next)
      }),
    [queryClient, fresh],
  )
  return useMemo(
    () =>
      tauri
        ? {
            position: display.position,
            groups: groups.map((entry) =>
              entry.engine === null && shared
                ? withSharing(entry, shared)
                : entry,
            ),
            refresh: reread,
            requestRow: (id) => display.demand(id, listWorkspaces),
            hide: change('hideWorkspace'),
            show: change('showWorkspace'),
            share: change('shareWorkspace'),
            switchTo: (shown, row, ready = () => Promise.resolve(true)) =>
              switchToRow(shown, row, {
                answer,
                runSwitch,
                ready,
                focus: async (group, entry) => {
                  // The list is late when that window closed since.
                  if (!(await focusWorkspace(group.engine, entry.key)))
                    refresh()
                },
                open: async (group, entry, run) => {
                  if (group.current) return openPath(entry.path)
                  await run(entry.name, () =>
                    switchWorkspace(group.engine, entry.key, entry.path),
                  )
                },
              }),
            openInWindow: fresh(async (group, entry) => {
              await openWorkspaceWindow(group.engine, entry.key, entry.path)
            }),
            forget: fresh(async (group, entry) => {
              // The engine refuses these too; the fresh row tells it first.
              const blocked = forgetBlocked(entry)
              if (blocked) throw new Error(blocked)
              await forgetWorkspace(group.engine, entry.key)
              display.forget(group.engine, entry.key)
              refresh()
              void queryClient.invalidateQueries({ queryKey: sharingKey })
            }),
            create: (group, name) => createEngineWorkspace(group.engine, name),
            chooseFolder: async () => {
              const path = await open({ directory: true })
              return typeof path === 'string' ? path : undefined
            },
            folderSource: (engine, current) =>
              remoteFolderSource(
                current ? currentFolder : undefined,
                (folder) => browseEngineFolder(engine, folder),
              ),
            focusFolder: (group, path) => focusEngineFolder(group.engine, path),
            openFolder: async (group, path, picked) => {
              if (group.current) return openPath(path, picked)
              await runSwitch(workspaceName(path), () =>
                openEngineFolder(group.engine, path, picked),
              )
            },
          }
        : undefined,
    [
      tauri,
      groups,
      shared,
      refresh,
      reread,
      openPath,
      currentFolder,
      runSwitch,
      change,
      fresh,
      answer,
      display,
      queryClient,
    ],
  )
}
