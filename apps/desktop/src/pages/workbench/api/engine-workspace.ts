import { useQuery, useQueryClient } from '@tanstack/react-query'
import { open, save } from '@tauri-apps/plugin-dialog'
import { useCallback, useEffect, useState } from 'react'
import { parseTabs, type WorkspaceTabs } from '../model/workspace-tabs'
import type { WelcomeWorkspace } from '../ui/welcome/welcome'
import {
  isTauri,
  listDirectory,
  listRecentWorkspaces,
  openFolder,
  openWorkspace,
  saveWorkspaceState,
  startupFolders,
  writeWorkspace,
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

const messageOf = (thrown: unknown) =>
  thrown instanceof Error ? thrown.message : String(thrown)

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
): Promise<WorkspaceTabs | undefined> {
  const parsed = parseTabs(state)
  if (!parsed) return undefined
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
      return active === undefined ? { tabs } : { tabs, active }
    }),
  )
  return { groups: groups.filter((group) => group.tabs.length > 0) }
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
 *   and keep the state of the tabs. Outside
 *   Tauri, no workspace and no action.
 */
export function useEngineWorkspace() {
  const tauri = isTauri()
  const queryClient = useQueryClient()
  const [current, setCurrent] = useState<{
    workspace: Workspace
    continues: boolean
    /**
     * The keys of the workspaces that it continues: their sessions show in
     * it, because their tabs stay.
     */
    from: string[]
  }>()
  const [openError, setOpenError] = useState<OpenError>()
  const recent = useQuery({
    queryKey: ['engine', 'workspaces', 'recent'],
    queryFn: listRecentWorkspaces,
    enabled: tauri,
  })

  const show = useCallback(
    async (workspace: Workspace, continues: boolean) => {
      // The projects open first, so that the Explorer has them at once, and
      // so that the engine can list the folders of the file tabs.
      await Promise.all(
        workspace.projects.map((project) =>
          queryClient
            .fetchQuery({
              queryKey: ['engine', 'open', project],
              queryFn: () => openFolder(project),
              staleTime: Infinity,
            })
            .catch(() => undefined),
        ),
      )
      const state = continues ? undefined : await existingTabs(workspace.state)
      setOpenError(undefined)
      setCurrent((last) => ({
        workspace: { ...workspace, state },
        continues,
        from:
          continues && last
            ? [...last.from, last.workspace.key].filter(
                (key) => key !== workspace.key,
              )
            : [],
      }))
      void queryClient.invalidateQueries({
        queryKey: ['engine', 'workspaces', 'recent'],
      })
    },
    [queryClient],
  )

  const openPath = useCallback(
    async (path: string) => {
      try {
        await show(await openWorkspace(path), false)
      } catch (thrown) {
        setOpenError({ project: path, message: messageOf(thrown) })
      }
    },
    [show],
  )

  useEffect(() => {
    if (!tauri) return
    let cancelled = false
    void Promise.all([startupFolders(), listRecentWorkspaces()])
      .then(([folders, last]) => {
        const path = folders[0] ?? last[0]?.file ?? last[0]?.key
        if (path && !cancelled) return openPath(path)
      })
      .catch(() => {})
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
      await show(
        await writeWorkspace(file, [...now.projects, folder], now.settings),
        true,
      )
    } catch (thrown) {
      setOpenError({ project: file, message: messageOf(thrown) })
    }
  }

  async function removeProject(project: string) {
    const now = current?.workspace
    if (!now?.file) return
    try {
      await show(
        await writeWorkspace(
          now.file,
          now.projects.filter((path) => path !== project),
          now.settings,
        ),
        true,
      )
    } catch (thrown) {
      setOpenError({ project: now.file, message: messageOf(thrown) })
    }
  }

  /** Writes new settings to the workspace file. Rejects with the reason. */
  async function writeSettings(settings: WorkspaceSettings) {
    const now = current?.workspace
    if (!now?.file) return
    await show(await writeWorkspace(now.file, now.projects, settings), true)
  }

  const saveState = useCallback((key: string, state: WorkspaceTabs) => {
    void saveWorkspaceState(key, state).catch(() => {})
  }, [])

  const recentWorkspaces: WelcomeWorkspace[] = (recent.data ?? []).map(
    ({ key, name, file }) => ({
      id: key,
      name,
      detail: file ?? key,
      file: Boolean(file),
    }),
  )

  return tauri
    ? {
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
        removeProject: current?.workspace.file
          ? (project: string) => void removeProject(project)
          : undefined,
        writeSettings: current?.workspace.file ? writeSettings : undefined,
        saveState,
      }
    : {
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
      }
}
