import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  createEngineWorkspace,
  focusWorkspace,
  forgetWorkspace,
  isTauri,
  lastWorkspaces,
  listEngineProjects,
  listWorkspaces,
  localSharing,
  readRunningSharing,
  onWorkspaceClaims,
  focusEngineFolder,
  openEngineFolder,
  openWorkspaceWindow,
  probeLocalWorkspaces,
  startLocalEngine,
  switchWorkspace,
  type SharingAction,
  type SharingState,
  type WorkspaceSection,
} from '@/shared/api'
import { errorText } from '@/shared/lib'
import { useLayout } from '../model/layout'
import { workspaceName } from '../model/switch-progress'
import {
  forgetBlocked,
  freshEntry,
  readsSharing,
  withLocal,
  type WorkspaceAction,
  type WorkspaceGroup,
  type WorkspaceList,
} from '../model/workspace-list'

const sectionsKey = ['engine', 'workspaces', 'sections'] as const
/** The local engine that no window uses, which only the shown view asks. */
const localKey = ['engine', 'workspaces', 'local'] as const
/** The same list as Settings > Engine reads. */
const sharingKey = ['local-sharing'] as const
/** The last answers that the app core keeps, which the view shows at once. */
const lastKey = ['engine', 'workspaces', 'last'] as const

/** The read of the list of the shown view, which each opening starts. */
const shownList = {
  queryKey: [...sectionsKey, true],
  queryFn: () => listWorkspaces(true),
  gcTime: 0,
}
/** The probe of the local engine of the shown view. */
const shownProbe = {
  queryKey: [...localKey, true],
  queryFn: probeLocalWorkspaces,
  staleTime: Infinity,
  gcTime: 0,
}

/**
 * The fresh answer of the engine `engine` for an action on a row of the
 * shown view that shows its last answer: the reads that the opening of the
 * view started, which the action waits for, with no new request
 * (`docs/architecture/workbench.md`, "Workspaces view", rule 4). The app
 * core gives up on each engine after 3 seconds. Without such a read, as
 * after the view closed, the action keeps `shown`.
 */
export async function freshAnswer(
  queryClient: QueryClient,
  engine: string | null,
  shown: WorkspaceGroup,
): Promise<WorkspaceGroup | undefined> {
  if (!queryClient.getQueryCache().find({ queryKey: shownList.queryKey }))
    return { ...shown, refreshing: false }
  const listed = await queryClient.ensureQueryData(shownList)
  const section = listed.find((item) => item.engine === engine)
  if (section || engine !== null) return section && group(section)
  const local = await queryClient.ensureQueryData(shownProbe)
  return local ? group(local) : undefined
}

/**
 * Takes a workspace that Remove from recent took out of the local engine
 * from the answer of the probe, which the view keeps until it closes: the
 * list of the windows reads again by itself, and a removal asks the local
 * engine nothing more (`docs/architecture/workbench.md`, "Workspaces view",
 * rule 7).
 */
export function forgotten(
  queryClient: QueryClient,
  engine: string | null,
  key: string,
) {
  if (engine !== null) return
  queryClient.setQueriesData<WorkspaceSection | null>(
    { queryKey: localKey },
    (section) =>
      section && {
        ...section,
        workspaces: section.workspaces.filter((row) => row.key !== key),
      },
  )
}

function onVisibilityChange(refresh: () => void) {
  document.addEventListener('visibilitychange', refresh)
  return () => document.removeEventListener('visibilitychange', refresh)
}

function group(section: WorkspaceSection): WorkspaceGroup {
  return {
    engine: section.engine,
    current: section.current,
    stopped: section.stopped,
    checking: section.checking || undefined,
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
    })),
  }
}

/** A group of the last answer, which the view shows while it asks again. */
function refreshing(last: WorkspaceGroup): WorkspaceGroup {
  return last.checking ? last : { ...last, refreshing: true }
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

/**
 * The list of the workspaces for the Workspaces view, the Switch workspace
 * list and the Welcome tab (`docs/architecture/workbench.md`, "Workspaces
 * view"). It reads the app core again when a window shows another workspace
 * or closes and when a terminal of this window's engine starts or ends
 * (`sessions` changes). Focus also refreshes the list of open windows
 * when the Workspaces view is closed. Only the shown view asks the local
 * engine that no window uses whether it runs: when it opens, at Retry and at
 * Start, never at a change of focus or of the terminals, so that the engine
 * keeps its idle stop. While the shown view waits for the first answer
 * after it opens, it shows the last answers that the app core keeps, with
 * `refreshing`.
 *
 * @param openPath - Opens a path of this window's engine in this window.
 * @param runSwitch - Runs a switch that moves this window to another engine,
 *   with the progress of a switch to the workspace of the name.
 */
export function useEngineWorkspaces(
  openPath: (path: string) => void,
  sessions: unknown,
  runSwitch: (name: string, run: () => Promise<void>) => Promise<void>,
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
  // The probe of the shown view. Its key holds `includeSaved`, and the view
  // that closes drops its answer, so that each opening asks again.
  const probe = useQuery({
    ...shownProbe,
    queryKey: [...localKey, includeSaved],
    enabled: tauri && includeSaved,
    refetchOnWindowFocus: false,
  })
  // The last answers of the shown view, which ask no engine: each opening
  // reads them once, before the first answer.
  const last = useQuery({
    queryKey: [...lastKey, includeSaved],
    queryFn: () => lastWorkspaces(true),
    enabled: tauri && includeSaved,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  // A change of the windows or of the terminals reads the list of the
  // windows again, and asks the local engine nothing more.
  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: sectionsKey })
  }, [queryClient])
  useEffect(
    () => (tauri ? onWorkspaceClaims(refresh) : undefined),
    [tauri, refresh],
  )
  useEffect(() => {
    if (tauri) refresh()
  }, [tauri, refresh, sessions])
  // Retry and the opening of the list ask the local engine too, and what
  // the other devices see of its workspaces.
  const reread = useCallback(() => {
    refresh()
    void queryClient.invalidateQueries({ queryKey: localKey })
    void queryClient.invalidateQueries({ queryKey: sharingKey })
  }, [queryClient, refresh])
  // Until the first answer of the opening, the view shows the last answers.
  const waiting = includeSaved && sections.isPlaceholderData
  const data = sections.data
  const before = last.data
  const local = useMemo((): WorkspaceGroup | 'checking' | undefined => {
    if (!includeSaved) return undefined
    if (probe.isError)
      return {
        engine: null,
        current: false,
        entries: [],
        error: errorText(probe.error),
      }
    if (probe.data === undefined)
      return before?.local ? refreshing(group(before.local)) : 'checking'
    return probe.data ? group(probe.data) : undefined
  }, [includeSaved, probe.isError, probe.error, probe.data, before])
  const groups = useMemo(
    () =>
      withLocal(
        waiting && before
          ? before.sections.map((section) => refreshing(group(section)))
          : (data?.map(group) ?? []),
        local,
      ),
    [waiting, before, data, local],
  )
  const sharing = useQuery({
    queryKey: sharingKey,
    queryFn: readRunningSharing,
    enabled: tauri && readsSharing(includeSaved, groups),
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
  // An action on a row that shows the last answer acts on the row of the
  // fresh answer, or refuses when the workspace left the list.
  const fresh = useCallback(
    (action: WorkspaceAction): WorkspaceAction =>
      async (shown, row) => {
        const latest = await freshEntry(shown, row, (engine) =>
          freshAnswer(queryClient, engine, shown),
        )
        await action(latest.group, latest.entry)
      },
    [queryClient],
  )
  const change = useCallback(
    (action: SharingAction['action']) =>
      fresh(async (_group, entry) => {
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
            groups: groups.map((entry) =>
              entry.engine === null && shared
                ? withSharing(entry, shared)
                : entry,
            ),
            refresh: reread,
            hide: change('hideWorkspace'),
            show: change('showWorkspace'),
            share: change('shareWorkspace'),
            switchTo: async (shown, row) => {
              const show: WorkspaceAction = async (group, entry) => {
                if (entry.window === 'this') return
                // The list is late when that window closed since.
                if (entry.window === 'other') {
                  if (!(await focusWorkspace(group.engine, entry.key)))
                    refresh()
                  return
                }
                if (group.current) return openPath(entry.path)
                await runSwitch(entry.name, () =>
                  switchWorkspace(group.engine, entry.key, entry.path),
                )
              }
              // The wait for the fresh answer is a part of the switch.
              if (!shown.refreshing) return show(shown, row)
              await runSwitch(row.name, () => fresh(show)(shown, row))
            },
            openInWindow: fresh(async (group, entry) => {
              await openWorkspaceWindow(group.engine, entry.key, entry.path)
            }),
            forget: fresh(async (group, entry) => {
              // The engine refuses these too; the fresh row tells it first.
              const blocked = forgetBlocked(entry)
              if (blocked) throw new Error(blocked)
              await forgetWorkspace(group.engine, entry.key).finally(refresh)
              forgotten(queryClient, group.engine, entry.key)
            }),
            // The list reads again before Start ends, so that its section
            // shows the engine that runs.
            start: () =>
              startLocalEngine().finally(() =>
                queryClient.invalidateQueries({ queryKey: localKey }),
              ),
            create: (group, name) => createEngineWorkspace(group.engine, name),
            chooseFolder: async () => {
              const path = await open({ directory: true })
              return typeof path === 'string' ? path : undefined
            },
            folders: (group) => listEngineProjects(group.engine),
            focusFolder: (group, path) => focusEngineFolder(group.engine, path),
            openFolder: async (group, path) => {
              if (group.current) return openPath(path)
              await runSwitch(workspaceName(path), () =>
                openEngineFolder(group.engine, path),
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
      runSwitch,
      change,
      fresh,
      queryClient,
    ],
  )
}
