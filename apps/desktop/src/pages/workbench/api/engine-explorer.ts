import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import {
  uniqueRepositories,
  type ExplorerRepository,
  type ExplorerSource,
} from '../model/explorer'
import {
  createDirectory,
  deleteEntry,
  isTauri,
  listDirectory,
  listEngines,
  readSettings,
  writeSettings,
  openFolder,
  readStatus,
  copyEntry,
  renameEntry,
  replaceMatches,
  searchFiles,
  searchText,
  writeFile,
  type Repository,
} from '@/shared/api'
import { worktreeWatch } from './engine-stream'

/**
 * The Explorer reads the folders and the git status from the engine, and
 * changes the entries through it. A new file is a write with no version,
 * which refuses a name that is there.
 */
const engineSource: ExplorerSource = {
  id: 'engine',
  async approveWorktree(project, path) {
    const [{ current: engine }, settings] = await Promise.all([
      listEngines(),
      readSettings(),
    ])
    const previous = settings.approvedWorktrees ?? []
    if (
      previous.some(
        (entry) =>
          entry.engine === engine &&
          entry.project === project &&
          entry.path === path,
      )
    )
      return
    await writeSettings({
      ...settings,
      approvedWorktrees: [...previous, { engine, project, path }],
    })
  },
  listDirectory,
  readStatus,
  createFile: async (worktree, path) => {
    await writeFile(worktree, path, '')
  },
  createDirectory,
  copyEntry,
  renameEntry,
  deleteEntry,
  replaceMatches,
  searchFiles,
  searchText,
}

/** The query of a project that the engine opened, which the windows share. */
export function projectQuery(path: string) {
  return {
    queryKey: ['engine', 'open', path],
    queryFn: () => openFolder(path),
  }
}

/**
 * The projects of the current workspace, as the engine opened them.
 *
 * @returns The repositories in the order of the projects, each with the
 * path of its project, without a repeat when two projects share one; the
 * projects that did not open, with the message of the engine; and the
 * source of the Explorer.
 */
export function useEngineExplorer(projects: string[]) {
  const tauri = isTauri()
  // When each path of a worktree can be new, its repository can have other
  // worktrees: the folders that hold it open again.
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!tauri) return
    return worktreeWatch.subscribe(({ worktree, paths }) => {
      if (paths !== null) return
      void queryClient.invalidateQueries({
        predicate: ({ queryKey, state }) =>
          queryKey[0] === 'engine' &&
          queryKey[1] === 'open' &&
          (state.data as Repository | undefined)?.worktrees.some(
            ({ path }) => path === worktree,
          ) === true,
      })
    })
  }, [tauri, queryClient])
  const opened = useQueries({
    queries: projects.map((path) => ({
      ...projectQuery(path),
      staleTime: Infinity,
      enabled: tauri,
    })),
  })
  const repositories: ExplorerRepository[] = uniqueRepositories(
    opened.map(
      ({ data }, index) => data && { ...data, project: projects[index] },
    ),
  )
  // Keep the registry live when Explorer is hidden. A removed checkout
  // must not regain its old watch when the connection is restored.
  const scope = JSON.stringify(
    repositories.flatMap((repo) => repo.worktrees.map((tree) => tree.path)),
  )
  useEffect(() => {
    if (tauri) worktreeWatch.sync(new Set<string>(JSON.parse(scope)))
  }, [tauri, scope])
  const errors = opened.flatMap(({ error }, index) =>
    error ? [{ project: projects[index] ?? '', message: error.message }] : [],
  )

  return {
    repositories,
    errors,
    explorer: tauri ? engineSource : undefined,
  }
}
