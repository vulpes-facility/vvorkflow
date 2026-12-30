import { queryOptions, useQueries, useQueryClient } from '@tanstack/react-query'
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
  locateEntry,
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
import { engineKeys } from '../model/query-keys'

/**
 * The Explorer reads the folders and the git status from the engine, and
 * changes the entries through it. A new file is a write with no version,
 * which refuses a name that is there.
 */
const engineSource: ExplorerSource = {
  id: 'engine',
  listDirectory,
  locateEntry,
  readStatus,
  createFile: async (worktree, path) => {
    await writeFile(worktree, path, '')
  },
  createDirectory,
  copyEntry,
  renameEntry,
  deleteEntry,
  replaceMatches,
  async searchFiles(trees, query) {
    await Promise.all(trees.map((tree) => worktreeWatch.watch(tree)))
    return searchFiles(trees, query)
  },
  searchText,
}

/** The query of a project that the engine `engine` opened, which the windows share. */
export function projectQuery(engine: string, path: string) {
  return queryOptions({
    queryKey: engineKeys.open(engine, path),
    queryFn: () => openFolder(path),
  })
}

/**
 * The projects of the current workspace, as the engine opened them.
 *
 * @returns The repositories in the order of the projects, each with the
 * path of its project, without a repeat when two projects share one; the
 * projects that did not open, with the message of the engine; and the
 * source of the Explorer.
 */
export function useEngineExplorer(engine: string, projects: string[]) {
  const tauri = isTauri()
  // When each path of a worktree can be new, its repository can have other
  // worktrees: the folders that hold it open again.
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!tauri) return
    return worktreeWatch.onReopen((worktree) =>
      queryClient.invalidateQueries({
        queryKey: engineKeys.opened(engine),
        predicate: ({ state }) =>
          worktree === undefined ||
          (state.data as Repository | undefined)?.worktrees.some(
            ({ path }) => path === worktree,
          ) === true,
      }),
    )
  }, [tauri, engine, queryClient])
  const opened = useQueries({
    queries: projects.map((path) => ({
      ...projectQuery(engine, path),
      staleTime: Infinity,
      refetchOnWindowFocus: 'always',
      retryOnMount: false,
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
    repositories.map(({ git, worktrees }) => ({
      anchor: git
        ? (worktrees.find((tree) => tree.current) ?? worktrees[0])?.path
        : undefined,
      paths: worktrees.map((tree) => tree.path),
    })),
  )
  useEffect(() => {
    if (!tauri) return
    const groups = JSON.parse(scope) as { anchor?: string; paths: string[] }[]
    worktreeWatch.sync(
      new Set(groups.flatMap((group) => group.paths)),
      new Set(groups.flatMap((group) => (group.anchor ? [group.anchor] : []))),
    )
  }, [tauri, engine, scope])
  useEffect(() => {
    if (tauri) return () => worktreeWatch.sync(new Set())
  }, [tauri, engine])
  const errors = opened.flatMap(({ error }, index) =>
    error ? [{ project: projects[index] ?? '', message: error.message }] : [],
  )

  return {
    repositories,
    errors,
    explorer: tauri ? engineSource : undefined,
  }
}
