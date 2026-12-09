import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import { useEffect, useState } from 'react'
import { uniqueRepositories, type ExplorerSource } from '@/pages/workbench'
import {
  createDirectory,
  deleteEntry,
  isTauri,
  listDirectory,
  openFolder,
  readStatus,
  renameEntry,
  searchText,
  startupFolders,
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
  listDirectory,
  readStatus,
  createFile: async (worktree, path) => {
    await writeFile(worktree, path, '')
  },
  createDirectory,
  renameEntry,
  deleteEntry,
  searchText,
}

/**
 * The folders that the engine opened: those of the command line, then each
 * folder that the user picks or opens from the projects.
 *
 * @returns The repositories, without a repeat when two folders share one, the
 * source of the Explorer, the action that asks the user for a folder, and the
 * action that opens a path.
 */
export function useEngineExplorer() {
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
  const startup = useQuery({
    queryKey: ['engine', 'startup'],
    queryFn: startupFolders,
    enabled: tauri,
    staleTime: Infinity,
  })
  const [picked, setPicked] = useState<string[]>([])
  const openPath = (path: string) =>
    setPicked((current) =>
      current.includes(path) ? current : [...current, path],
    )
  const paths = [...(startup.data ?? []), ...picked]
  const opened = useQueries({
    queries: paths.map((path) => ({
      queryKey: ['engine', 'open', path],
      queryFn: () => openFolder(path),
      staleTime: Infinity,
    })),
  })
  const repositories = uniqueRepositories(opened.map(({ data }) => data))

  async function openFromDialog() {
    const path = await open({ directory: true })
    if (typeof path === 'string') openPath(path)
  }

  return {
    repositories,
    explorer: tauri ? engineSource : undefined,
    onOpenFolder: tauri ? () => void openFromDialog() : undefined,
    openPath,
  }
}
