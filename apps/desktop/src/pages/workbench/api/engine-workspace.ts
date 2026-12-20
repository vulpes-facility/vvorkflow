import { editWorkspace, ProfileConflict } from './workspace-edit'
import { workspaceWatch } from './engine-stream'
import { displayPath } from '../model/display-path'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { open, save } from '@tauri-apps/plugin-dialog'
import { useCallback, useEffect, useState, useRef } from 'react'
import { continuedKeys } from '../model/terminal-owner'
import type { WorkspaceJournal } from '../model/workspace-journal'
import { parseTabs, type WorkspaceTabs } from '../model/workspace-tabs'
import type { WelcomeWorkspace } from '../ui/welcome/welcome'
import {
  isTauri,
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

/** The end of the name of a workspace file. */
const EXTENSION = '.vvorkflow-workspace'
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
    (tab) => 'editor' in tab && tab.editor?.draft && !roots.has(tab.worktree),
  )
  const found = (parsed.unavailable ?? []).filter(
    (tab) => 'editor' in tab && tab.editor?.draft && roots.has(tab.worktree),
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
          if (tab.kind === 'terminal' || tab.kind === 'browser') return true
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
 *   open, and the actions: open a path, open a folder or a workspace file
 *   that the user picks, add a project that the user picks, remove a
 *   project of a workspace file, write the settings of a workspace file,
 *   keep the state of the tabs, and hold the current workspace while a
 *   terminal starts. Outside Tauri, no workspace and no action.
 */
export function useEngineWorkspace(
  journal: WorkspaceJournal,
  refresh: () => Promise<readonly SessionInfo[] | undefined>,
) {
  const generation = useRef(0)
  const selected = useRef<string>(undefined)
  /** The keys of the workspaces that the selected one continues. */
  const continued = useRef<string[]>([])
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
  const [openError, setOpenError] = useState<OpenError>()
  const recent = useQuery({
    queryKey: ['engine', 'workspaces', 'recent'],
    queryFn: listRecentWorkspaces,
    enabled: tauri,
  })

  const key = current?.workspace.key
  const version = current?.workspace.version
  const legacy = !!current?.workspace.file && version === undefined
  useEffect(() => {
    if (!key || !tauri || legacy) return
    return workspaceWatch.subscribe({
      key,
      update(next) {
        setCurrent((last) => {
          if (last?.workspace.key !== key || last.workspace.version !== version)
            return last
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
    })
  }, [key, version, tauri, legacy])

  const show = useCallback(
    async (
      workspace: Workspace,
      continues: boolean,
      request: number,
      detached?: string[],
    ) => {
      // The projects open first, so that the Explorer has them at once, and
      // so that the engine can list the folders of the file tabs.
      if (request !== generation.current) return false
      const repositories = await Promise.all(
        workspace.projects.map((project) =>
          queryClient
            .fetchQuery({
              queryKey: ['engine', 'open', project],
              queryFn: () => openFolder(project),
              // Changes while this workspace was closed were not watched.
              staleTime: 0,
            })
            .catch(() => undefined),
        ),
      )
      if (request !== generation.current) return false
      const same = workspace.key === selected.current
      const roots = new Set(
        repositories.flatMap(
          (repository) => repository?.worktrees.map((tree) => tree.path) ?? [],
        ),
      )
      const [state, sessions] = await Promise.all([
        continues || same ? undefined : existingTabs(workspace.state, roots),
        continues || same ? undefined : refresh(),
      ])
      if (
        request !== generation.current ||
        !(await journal.flush()) ||
        request !== generation.current
      )
        return false
      // A workspace continues the last one when it takes its tabs, and the
      // workspaces of the sessions that its saved tabs name when it opens.
      let from = continued.current
      if (!same) {
        const wanted =
          continues && selected.current
            ? [...continued.current, selected.current]
            : continuedKeys(state, sessions ?? [], workspace.key)
        const owned = await claimWorkspace(workspace.key, wanted)
        if (!owned) return false
        if (request !== generation.current) {
          await claimWorkspace(selected.current ?? null, continued.current)
          return false
        }
        from = owned
      }
      const kept = continues || same ? journal.snapshot() : undefined
      const keptDetached = detached ?? [...journal.detached]
      selected.current = workspace.key
      continued.current = from
      setOpenError(undefined)
      setCurrent((last) => ({
        workspace: {
          ...workspace,
          state:
            continues || same
              ? {
                  ...parseTabs(last?.workspace.state),
                  groups: kept?.groups ?? [],
                  detached: keptDetached,
                }
              : state,
        },
        continues: continues || same,
        from,
      }))
      void queryClient.invalidateQueries({
        queryKey: ['engine', 'workspaces', 'recent'],
      })
      return true
    },
    [queryClient, journal, refresh],
  )

  const openPath = useCallback(
    async (path: string) => {
      const request = ++generation.current
      try {
        await show(await openWorkspace(path), false, request)
      } catch (thrown) {
        if (request === generation.current)
          setOpenError({
            project: path,
            message: workspaceFailure(path, thrown),
          })
      }
    },
    [show],
  )

  useEffect(() => {
    if (!tauri) return
    const initial = generation.current
    let cancelled = false
    void Promise.all([startupFolders(), listRecentWorkspaces()])
      .then(([folders, last]) => {
        if (folders === null) return
        const path = folders[0] ?? last[0]?.file ?? last[0]?.key
        if (path && !cancelled && initial === generation.current)
          return openPath(path)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setStarting(false)
      })
    return () => {
      cancelled = true
    }
  }, [tauri, openPath])

  async function openFromDialog(directory: boolean) {
    const path = await open(
      directory ? { directory: true } : { filters: WORKSPACE_FILTER },
    )
    if (typeof path === 'string') await openPath(path)
  }

  async function addProject() {
    const folder = await open({ directory: true })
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
    try {
      const request = ++generation.current
      await show(
        now.file
          ? await editWorkspace(now, { add: folder })
          : await writeWorkspace(
              file,
              [...now.projects, folder],
              now.settings,
              '',
            ),
        true,
        request,
      )
    } catch (thrown) {
      setOpenError({ project: file, message: workspaceFailure(file, thrown) })
    }
  }

  async function removeProject(project: string, detached: string[]) {
    const now = current?.workspace
    if (!now?.file) return false
    const request = ++generation.current
    if (!(await journal.flush()) || request !== generation.current) return false
    try {
      return await show(
        await editWorkspace(now, { remove: project }),
        true,
        request,
        detached,
      )
    } catch (thrown) {
      setOpenError({
        project: now.file,
        message: workspaceFailure(now.file, thrown),
      })
      return false
    }
  }

  /** Writes new settings to the workspace file. Rejects with the reason. */
  async function writeSettings(settings: WorkspaceSettings) {
    const now = current?.workspace
    if (!now?.file) return
    const request = ++generation.current
    try {
      await show(await editWorkspace(now, { settings }), true, request)
    } catch (error) {
      if (!(error instanceof ProfileConflict)) throw error
      workspaceWatch.changed()
      setCurrent((last) =>
        last?.workspace.key === now.key
          ? { ...last, conflict: { message: error.message, settings } }
          : last,
      )
    }
  }

  const hold = useCallback(() => {
    const request = generation.current
    const key = selected.current
    return () => request === generation.current && key === selected.current
  }, [])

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

  const recentWorkspaces: WelcomeWorkspace[] = (recent.data ?? []).map(
    ({ key, name, file }) => ({
      id: key,
      name,
      detail: displayPath(file ?? key),
      file: Boolean(file),
    }),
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
  }

  return tauri
    ? {
        syncProblem: syncProblem(),
        starting: starting && !current,
        workspace: current?.workspace,
        continues: current?.continues ?? false,
        from: current?.from,
        recentWorkspaces,
        openError,
        openPath: (path: string) => void openPath(path),
        openFolder: () => void openFromDialog(true),
        openWorkspace: () => void openFromDialog(false),
        openRecent: (workspace: WelcomeWorkspace) =>
          void openPath(
            recent.data?.find(({ key }) => key === workspace.id)?.file ??
              workspace.id,
          ),
        addProject: () => void addProject(),
        removeProject: current?.workspace.file ? removeProject : undefined,
        writeSettings: current?.workspace.file ? writeSettings : undefined,
        saveState,
        hold,
      }
    : {
        syncProblem: undefined,
        starting: false,
        workspace: undefined,
        continues: false,
        from: undefined,
        recentWorkspaces,
        openError: undefined,
        openPath: (_path: string) => {},
        openFolder: undefined,
        openWorkspace: undefined,
        openRecent: undefined,
        addProject: undefined,
        removeProject: undefined,
        writeSettings: undefined,
        saveState,
        hold,
      }
}
