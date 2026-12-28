import { queryOptions } from '@tanstack/react-query'
import {
  listDirectory,
  listProjects,
  listRecentWorkspaces,
  listSessions,
  readFile,
  readProjectSettings,
  type DirectoryEntry,
  type WorktreeWatch,
} from '@/shared/api'
import { baseScope, engineScope } from '@/shared/lib'
import { checkCopy, computers, draftCount, type CopyTarget } from './computers'
import { readChanges, readDiff } from './git'
import { appVersion, checkRelease } from './release'

/**
 * The query keys of the Android app (`docs/architecture/workbench.md`,
 * "Query keys"): the base is the app core of this device, and the engine is
 * the PC of the connection, by its id. The data of a worktree is under its
 * key in {@link pcKeys.files}, so that a change of the worktree reads all of
 * it again.
 */
export const baseKeys = {
  computers: [...baseScope, 'computers'],
  release: [...baseScope, 'release'],
  version: [...baseScope, 'app-version'],
  drafts: (computer: string | undefined) =>
    [...baseScope, 'pc-drafts', computer] as const,
} as const

export const pcKeys = {
  projects: (pc: string) => [...engineScope(pc), 'projects'] as const,
  recent: (pc: string) => [...engineScope(pc), 'recent'] as const,
  files: (pc: string, worktree: string | undefined) =>
    [...engineScope(pc), 'files', worktree] as const,
  folder: (pc: string, worktree: string | undefined, path: string) =>
    [...pcKeys.files(pc, worktree), 'folder', path] as const,
  status: (pc: string, worktree: string | undefined) =>
    [...pcKeys.files(pc, worktree), 'status'] as const,
  text: (pc: string, worktree: string, path: string) =>
    [...pcKeys.files(pc, worktree), 'text', path] as const,
  diff: (pc: string, worktree: string, path: string) =>
    [...pcKeys.files(pc, worktree), 'diff', path] as const,
  settings: (pc: string, worktree: string | undefined) =>
    [...pcKeys.files(pc, worktree), 'settings'] as const,
  sessions: (pc: string, workspace: string) =>
    [...engineScope(pc), 'sessions', workspace] as const,
  copy: (pc: string, target: CopyTarget) =>
    [...engineScope(pc), 'copy', target] as const,
}

export const computersQuery = queryOptions({
  queryKey: baseKeys.computers,
  queryFn: computers,
})

/** The count of the drafts that forgetting the PC `computer` deletes. */
export const draftsQuery = (computer: string | undefined) =>
  queryOptions({
    queryKey: baseKeys.drafts(computer),
    queryFn: () => draftCount(computer!),
    enabled: computer !== undefined,
    gcTime: 0,
    retry: false,
  })

export const releaseQuery = queryOptions({
  queryKey: baseKeys.release,
  queryFn: checkRelease,
  staleTime: Infinity,
})

export const versionQuery = queryOptions({
  queryKey: baseKeys.version,
  queryFn: appVersion,
  staleTime: Infinity,
  retry: false,
})

export const projectsQuery = (pc: string) =>
  queryOptions({ queryKey: pcKeys.projects(pc), queryFn: listProjects })

export const recentQuery = (pc: string) =>
  queryOptions({ queryKey: pcKeys.recent(pc), queryFn: listRecentWorkspaces })

/** The entries of a folder in name order, after the watch of its worktree. */
export const folderQuery = (
  pc: string,
  watch: WorktreeWatch,
  root: string | undefined,
  path: string,
  byName: (a: DirectoryEntry, b: DirectoryEntry) => number,
) =>
  queryOptions({
    queryKey: pcKeys.folder(pc, root, path),
    queryFn: async () => {
      if (!root) throw new Error('Select a project folder.')
      await watch.watch(root)
      return (await listDirectory(root, path)).sort(byName)
    },
  })

/** The status of a worktree, which goes with its files. */
export const statusQuery = (
  pc: string,
  watch: WorktreeWatch,
  worktree: string | undefined,
) =>
  queryOptions({
    queryKey: pcKeys.status(pc, worktree),
    queryFn: () => readChanges(watch, worktree!),
  })

/** The text of a file, after the watch of its worktree. */
export const textQuery = (
  pc: string,
  watch: WorktreeWatch,
  worktree: string,
  path: string,
) =>
  queryOptions({
    queryKey: pcKeys.text(pc, worktree, path),
    gcTime: 0,
    queryFn: async () => {
      await watch.watch(worktree)
      return readFile(worktree, path)
    },
  })

/** The two texts of the diff of a file, which Back lets go, as the editor does. */
export const diffQuery = (
  pc: string,
  watch: WorktreeWatch,
  worktree: string,
  path: string,
) =>
  queryOptions({
    queryKey: pcKeys.diff(pc, worktree, path),
    queryFn: () => readDiff(watch, worktree, path),
    gcTime: 0,
  })

/** The project settings of the folder of a new terminal. */
export const settingsQuery = (pc: string, root: string | undefined) =>
  queryOptions({
    queryKey: pcKeys.settings(pc, root),
    queryFn: () => (root ? readProjectSettings(root) : null),
    gcTime: 0,
  })

/** The terminal sessions of the workspace `workspace`. */
export const sessionsQuery = (pc: string, workspace: string) =>
  queryOptions({
    queryKey: pcKeys.sessions(pc, workspace),
    queryFn: async () =>
      (await listSessions()).filter(
        (session) => session.workspace === workspace,
      ),
    gcTime: 0,
  })

/** The check of a file before its read-only copy opens in a viewer. */
export const copyQuery = (pc: string, target: CopyTarget) =>
  queryOptions({
    queryKey: pcKeys.copy(pc, target),
    queryFn: async () => {
      await checkCopy(target)
      return true
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
