import { editWorkspace, ProfileConflict } from './workspace-edit'
import { workspaceWatch } from './engine-stream'
import { useQueryClient } from '@tanstack/react-query'
import { open, save } from '@tauri-apps/plugin-dialog'
import { useCallback, useEffect, useState } from 'react'
import {
  WORKSPACE_EXTENSION as EXTENSION,
  workspaceName,
  type Switching,
} from '../model/switch-progress'
import type { WorkspaceJournal } from '../model/workspace-journal'
import type { RunSwitch } from '../model/workspace-list'
import { WorkspaceSwitch } from '../model/workspace-switch'
import { parseTabs, type WorkspaceTabs } from '../model/workspace-tabs'
import { errorText } from '@/shared/lib'
import {
  isTauri,
  type PickedFolder,
  listDirectory,
  listRecentWorkspaces,
  openFolder,
  openWorkspace,
  removalMessage,
  sameDefinition,
  workspaceFailure,
  legacyWorkspaceMessage,
  saveWorkspaceState,
  startupFolders,
  claimWorkspace,
  writeWorkspace,
  type SessionInfo,
  type Workspace,
  type WorkspaceSettings,
} from '@/shared/api'

const WORKSPACE_FILTER = [
  { name: 'Workspace', extensions: ['vvorkflow-workspace'] },
]

/** A path that did not open, with the message of the engine. */
export interface OpenError {
  project: string
  message: string
}

/** The folder of a path, with the separator of the path. */
function folderOf(path: string): string {
  const end = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return end > 0 ? path.slice(0, end) : path
}

/**
 * The state without the file tabs whose file is gone, so that they do not
 * come back (`docs/architecture.md`, "Workspaces", "Tabs", rule 5): the
 * folder of each file must list it.
 */
async function existingTabs(
  state: unknown,
  roots: ReadonlySet<string>,
): Promise<WorkspaceTabs | undefined> {
  const parsed = parseTabs(state)
  if (!parsed) return undefined
  const unavailable = [
    ...(parsed.unavailable ?? []),
    ...parsed.groups.flatMap((group) => group.tabs),
  ].filter(
    (tab) =>
      'worktree' in tab &&
      'editor' in tab &&
      tab.editor?.draft &&
      !roots.has(tab.worktree),
  )
  const found = (parsed.unavailable ?? []).filter(
    (tab) =>
      'worktree' in tab &&
      'editor' in tab &&
      tab.editor?.draft &&
      roots.has(tab.worktree),
  )
  if (found.length) parsed.groups.push({ tabs: found })
  const listings = new Map<string, Promise<Set<string>>>()
  const names = (worktree: string, folder: string) => {
    const key = `${worktree}\0${folder}`
    let listing = listings.get(key)
    if (!listing) {
      listing = listDirectory(worktree, folder).then(
        (entries) =>
          new Set(
            entries
              .filter((entry) => entry.kind === 'file')
              .map((entry) => entry.name),
          ),
        () => new Set<string>(),
      )
      listings.set(key, listing)
    }
    return listing
  }
  const groups = await Promise.all(
    parsed.groups.map(async (group) => {
      const kept = await Promise.all(
        group.tabs.map(async (tab) => {
          // An untitled tab has no file, and keeps its text as a draft.
          if (
            tab.kind === 'terminal' ||
            tab.kind === 'browser' ||
            tab.kind === 'untitled'
          )
            return true
          if (!roots.has(tab.worktree)) return false
          if (tab.kind === 'review' || tab.editor?.draft) return true
          const slash = tab.path.lastIndexOf('/')
          const folder = slash < 0 ? '' : tab.path.slice(0, slash)
          return (await names(tab.worktree, folder)).has(
            tab.path.slice(slash + 1),
          )
        }),
      )
      const tabs = group.tabs.filter((_, index) => kept[index])
      const active =
        group.active === undefined || !kept[group.active]
          ? undefined
          : kept.slice(0, group.active).filter(Boolean).length
      return { ...group, tabs, active }
    }),
  )
  return { ...parsed, groups, unavailable }
}

/**
 * The current workspace of the window and the recent workspaces of the
 * engine (`docs/architecture.md`, "Workspaces"). At start, the current
 * workspace is the workspace of the first folder of the command line, or
 * the last workspace of the engine.
 *
 * @returns The current workspace with the state of its tabs, whether it
 *   continues the last one and the keys of the workspaces that it
 *   continues, the recent workspaces, the paths that did not
 *   open, the switch that runs for `PROGRESS_DELAY` or more, and the
 *   actions: open a path, run a switch that moves the window, open a
 *   folder or a workspace file that the user picks, add a project that the
 *   user picks, remove a project of a workspace file, write the settings of
 *   a workspace file, keep the state of the tabs, and hold the current
 *   workspace while a terminal starts. Outside Tauri, no workspace and no
 *   action.
 */
export function useEngineWorkspace(
  journal: WorkspaceJournal,
  refresh: () => Promise<readonly SessionInfo[] | undefined>,
) {
  const tauri = isTauri()
  const queryClient = useQueryClient()
  const [current, setCurrent] = useState<{
    workspace: Workspace
    notice?: string
    failure?: string
    conflict?: { message: string; settings: WorkspaceSettings }
    continues: boolean
    /**
     * The keys of the workspaces that it continues, which the window owns
     * too: their sessions show in it, because their tabs stay.
     */
    from: string[]
  }>()
  const [starting, setStarting] = useState(tauri)
  /** The switch that runs for `PROGRESS_DELAY` or more. */
  const [switching, setSwitching] = useState<Switching>()
  const [openError, setOpenError] = useState<OpenError>()
  /** The failure of the reopen of the last workspace at start. */
  const [reopenError, setReopenError] = useState<string>()
  const legacy =
    !!current?.workspace.file && current.workspace.version === undefined

  const [switcher] = useState(
    () =>
      new WorkspaceSwitch({
        open: (project) =>
          queryClient
            .fetchQuery({
              queryKey: ['engine', 'open', project],
              queryFn: () => openFolder(project),
              // Changes while this workspace was closed were not watched.
              staleTime: 0,
            })
            .catch(() => undefined),
        tabs: existingTabs,
        sessions: refresh,
        flush: journal.flush,
        claim: claimWorkspace,
        watch: (key) =>
          workspaceWatch.subscribe({
            key,
            update(next) {
              setCurrent((last) => {
                if (last?.workspace.key !== key) return last
                const before = last.workspace
                if (before.file !== next.file)
                  return {
                    ...last,
                    failure: 'The workspace file was replaced with a folder.',
                  }
                if (!last.failure && sameDefinition(before, next)) return last
                return {
                  ...last,
                  workspace: { ...next, state: before.state },
                  notice: removalMessage(before, next) ?? last.notice,
                  failure: undefined,
                }
              })
            },
            failed(error) {
              setCurrent((last) =>
                last?.workspace.key === key
                  ? { ...last, failure: workspaceFailure(key, error) }
                  : last,
              )
            },
          }),
        changed: workspaceWatch.changed,
        leave: () => setCurrent(undefined),
        progress: setSwitching,
        afterPaint: (run) => requestAnimationFrame(() => setTimeout(run)),
        show: ({ workspace, state, keeps, from, detached }) => {
          const kept = keeps ? journal.snapshot() : undefined
          const keptDetached = detached ?? [...journal.detached]
          setOpenError(undefined)
          setCurrent((last) => ({
            workspace: {
              ...workspace,
              state: keeps
                ? {
                    ...parseTabs(last?.workspace.state),
                    groups: kept?.groups ?? [],
                    detached: keptDetached,
                  }
                : state,
            },
            continues: keeps,
            from,
          }))
          // The recent workspaces and the window that shows each changed.
          queryClient.setQueryData<number>(
            ['workspace-change'],
            (n = 0) => n + 1,
          )
        },
      }),
  )

  useEffect(() => () => switcher.close(), [switcher])

  /**
   * Opens a workspace. Each open that the user asks for shares it with the
   * devices that reach the engine of this computer; the restore of the last
   * workspace passes `restore`, which shares nothing.
   */
  const openPath = useCallback(
    async (path: string, restore = false, picked?: PickedFolder) => {
      const request = switcher.next(workspaceName(path))
      await Promise.resolve()
        .then(() =>
          openWorkspace(path, picked?.approve ?? !restore, picked?.version),
        )
        .then((next) => switcher.show(next, false, request))
        .catch((thrown: unknown) => {
          if (picked) throw thrown
          if (switcher.isCurrent(request))
            setOpenError({
              project: path,
              message: workspaceFailure(path, thrown),
            })
        })
        .finally(() => switcher.end(request))
    },
    [switcher],
  )

  /**
   * Runs a switch that moves the window, such as to a workspace of another
   * engine, with the progress of a switch to the workspace `name`. Its
   * `current` tells whether no newer switch started since.
   */
  const runSwitch: RunSwitch = useCallback(
    async <T>(name: string, run: (current: () => boolean) => Promise<T>) => {
      const request = switcher.next(name)
      return run(() => switcher.isCurrent(request)).finally(() =>
        switcher.end(request),
      )
    },
    [switcher],
  )

  /** Reopens the last workspace of the engine, while `wanted` holds. */
  const reopenLast = useCallback(
    (wanted: () => boolean) => {
      setReopenError(undefined)
      return listRecentWorkspaces().then(
        ([last]) => {
          const path = last?.file ?? last?.key
          if (path && wanted()) return openPath(path, true)
        },
        (thrown: unknown) => {
          if (wanted())
            setReopenError(
              `The last workspace did not reopen. ${errorText(thrown)}`,
            )
        },
      )
    },
    [openPath],
  )

  useEffect(() => {
    if (!tauri) return
    const unchanged = switcher.hold()
    let cancelled = false
    // A folder of the command line opens at once, with no other request of
    // the engine before it, and a failure of its open shows with the folder
    // (`openPath`). Only a window with no such folder reopens the last
    // workspace, and a failure of that reopen shows in the status bar.
    void startupFolders()
      .then((folders) => {
        if (folders === null) return
        if (folders[0]) {
          if (!cancelled && unchanged()) return openPath(folders[0])
          return
        }
        return reopenLast(() => !cancelled && unchanged())
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setStarting(false)
      })
    return () => {
      cancelled = true
    }
  }, [tauri, openPath, switcher, reopenLast])

  async function openFromDialog(directory: boolean) {
    const path = await open(
      directory ? { directory: true } : { filters: WORKSPACE_FILTER },
    )
    if (typeof path === 'string') await openPath(path)
  }

  /** Adds `picked`, or a folder that the user picks, to the workspace. */
  async function addProject(picked?: string) {
    const folder = picked ?? (await open({ directory: true }))
    if (typeof folder !== 'string') return
    const now = current?.workspace
    if (!now) return openPath(folder)
    if (now.projects.includes(folder)) return
    // A workspace of one project gets a workspace file first, where the
    // user saves it.
    let file = now.file ?? undefined
    if (!file) {
      const picked = await save({
        defaultPath: `${folderOf(now.projects[0] ?? folder)}/${now.name}${EXTENSION}`,
        filters: WORKSPACE_FILTER,
      })
      if (!picked) return
      file = picked.endsWith(EXTENSION) ? picked : `${picked}${EXTENSION}`
    }
    const target = file
    const request = switcher.next()
    await Promise.resolve()
      .then(() =>
        now.file
          ? editWorkspace(now, { add: folder })
          : writeWorkspace(target, [...now.projects, folder], now.settings, ''),
      )
      .then((next) => switcher.show(next, true, request))
      .catch((thrown: unknown) =>
        setOpenError({
          project: target,
          message: workspaceFailure(target, thrown),
        }),
      )
  }

  async function removeProject(project: string, detached: string[]) {
    const now = current?.workspace
    const file = now?.file
    if (!now || !file) return false
    const request = switcher.next()
    if (!(await journal.flush()) || !switcher.isCurrent(request)) return false
    return Promise.resolve()
      .then(() => editWorkspace(now, { remove: project }))
      .then((next) => switcher.show(next, true, request, detached))
      .catch((thrown: unknown) => {
        setOpenError({ project: file, message: workspaceFailure(file, thrown) })
        return false
      })
  }

  /** Writes new settings to the workspace file. Rejects with the reason. */
  async function writeSettings(settings: WorkspaceSettings) {
    const now = current?.workspace
    if (!now?.file) return
    const request = switcher.next()
    await Promise.resolve()
      .then(() => editWorkspace(now, { settings }))
      .then((next) => switcher.show(next, true, request))
      .catch((error: unknown) => {
        if (!(error instanceof ProfileConflict)) throw error
        workspaceWatch.changed()
        const { message } = error
        setCurrent((last) =>
          last?.workspace.key === now.key
            ? { ...last, conflict: { message, settings } }
            : last,
        )
      })
  }

  const hold = switcher.hold

  const saveState = useCallback((key: string, state: WorkspaceTabs) => {
    if (
      new TextEncoder().encode(JSON.stringify({ key, state })).byteLength >
      16 * 1024 * 1024
    )
      throw new Error(
        'Workspace backup exceeds 16 MiB. Save files or close tabs and retry.',
      )
    return saveWorkspaceState(key, state)
  }, [])

  const openFolderPath = useCallback(
    (path: string, picked?: PickedFolder) => openPath(path, false, picked),
    [openPath],
  )
  const openLater = useCallback(
    (path: string) => void openPath(path),
    [openPath],
  )

  function syncProblem() {
    if (legacy)
      return { message: legacyWorkspaceMessage, tone: 'info' as const }
    if (current?.failure)
      return { message: current.failure, retry: workspaceWatch.changed }
    const conflict = current?.conflict
    if (conflict)
      return {
        message: conflict.message,
        retry: () =>
          void writeSettings(conflict.settings).catch((error: unknown) =>
            setCurrent((last) =>
              last?.conflict === conflict
                ? {
                    ...last,
                    failure: workspaceFailure(last.workspace.key, error),
                  }
                : last,
            ),
          ),
        dismiss: () =>
          setCurrent((last) => last && { ...last, conflict: undefined }),
      }
    if (current?.notice)
      return {
        message: current.notice,
        tone: 'info' as const,
        dismiss: () =>
          setCurrent((last) => last && { ...last, notice: undefined }),
      }
    if (!current && reopenError)
      return {
        message: reopenError,
        // A late answer never replaces a workspace that the user opened
        // since, and a second Retry before the answer opens nothing more.
        retry: () => void reopenLast(switcher.hold()),
        dismiss: () => setReopenError(undefined),
      }
  }

  return tauri
    ? {
        syncProblem: syncProblem(),
        starting: starting && !current,
        switching,
        runSwitch,
        openFolderPath,
        workspace: current?.workspace,
        continues: current?.continues ?? false,
        from: current?.from,
        openError,
        openPath: openLater,
        openFolder: () => void openFromDialog(true),
        openWorkspace: () => void openFromDialog(false),
        addProject: () => void addProject(),
        addFolder: addProject,
        removeProject: current?.workspace.file ? removeProject : undefined,
        writeSettings: current?.workspace.file ? writeSettings : undefined,
        saveState,
        hold,
      }
    : {
        syncProblem: undefined,
        starting: false,
        switching: undefined,
        runSwitch,
        openFolderPath,
        workspace: undefined,
        continues: false,
        from: undefined,
        openError: undefined,
        openPath: (_path: string) => {},
        openFolder: undefined,
        openWorkspace: undefined,
        addProject: undefined,
        addFolder: undefined,
        removeProject: undefined,
        writeSettings: undefined,
        saveState,
        hold,
      }
}
