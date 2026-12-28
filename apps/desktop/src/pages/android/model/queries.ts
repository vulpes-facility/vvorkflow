import { queryOptions } from '@tanstack/react-query'
import type { DirectoryEntry, SessionList, WorktreeWatch } from '@/shared/api'
import { baseScope, engineScope } from '@/shared/lib'
import type { CopyTarget, Ports } from './ports'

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

// Each query reads through the ports of the UI (`ports.ts`).

export const computersQuery = (ports: Ports) =>
  queryOptions({
    queryKey: baseKeys.computers,
    queryFn: ports.computers.list,
  })

/** The count of the drafts that forgetting the PC `computer` deletes. */
export const draftsQuery = (ports: Ports, computer: string | undefined) =>
  queryOptions({
    queryKey: baseKeys.drafts(computer),
    queryFn: () => ports.computers.drafts(computer!),
    enabled: computer !== undefined,
    gcTime: 0,
    retry: false,
  })

export const releaseQuery = (ports: Ports) =>
  queryOptions({
    queryKey: baseKeys.release,
    queryFn: ports.app.checkRelease,
    staleTime: Infinity,
  })

export const versionQuery = (ports: Ports) =>
  queryOptions({
    queryKey: baseKeys.version,
    queryFn: ports.app.version,
    staleTime: Infinity,
    retry: false,
  })

export const projectsQuery = (ports: Ports, pc: string) =>
  queryOptions({
    queryKey: pcKeys.projects(pc),
    queryFn: ports.engine.listProjects,
  })

export const recentQuery = (ports: Ports, pc: string) =>
  queryOptions({
    queryKey: pcKeys.recent(pc),
    queryFn: ports.engine.listRecentWorkspaces,
  })

/** The entries of a folder in name order, after the watch of its worktree. */
export const folderQuery = (
  ports: Ports,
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
      return (await ports.engine.listDirectory(root, path)).sort(byName)
    },
  })

/** The status of a worktree, which goes with its files. */
export const statusQuery = (
  ports: Ports,
  pc: string,
  watch: WorktreeWatch,
  worktree: string | undefined,
) =>
  queryOptions({
    queryKey: pcKeys.status(pc, worktree),
    queryFn: () => ports.git.changes(watch, worktree!),
  })

/** The text of a file, after the watch of its worktree. */
export const textQuery = (
  ports: Ports,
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
      return ports.engine.readFile(worktree, path)
    },
  })

/** The two texts of the diff of a file, which Back lets go, as the editor does. */
export const diffQuery = (
  ports: Ports,
  pc: string,
  watch: WorktreeWatch,
  worktree: string,
  path: string,
) =>
  queryOptions({
    queryKey: pcKeys.diff(pc, worktree, path),
    queryFn: () => ports.git.diff(watch, worktree, path),
    gcTime: 0,
  })

/** The project settings of the folder of a new terminal. */
export const settingsQuery = (
  ports: Ports,
  pc: string,
  root: string | undefined,
) =>
  queryOptions({
    queryKey: pcKeys.settings(pc, root),
    queryFn: () => (root ? ports.engine.readProjectSettings(root) : null),
    gcTime: 0,
  })

// Show the surviving sessions immediately and revalidate on entry for
// sessions started on the PC while the user was in Files.
export const sessionsQuery = (
  list: SessionList,
  pc: string,
  workspace: string,
) => {
  const current = () =>
    list.get().filter((session) => session.workspace === workspace)
  const initial = current()
  return queryOptions({
    queryKey: pcKeys.sessions(pc, workspace),
    initialData: initial.length ? initial : undefined,
    queryFn: async () => {
      await list.refresh()
      return current()
    },
    gcTime: 0,
  })
}

/** The check of a file before its read-only copy opens in a viewer. */
export const copyQuery = (ports: Ports, pc: string, target: CopyTarget) =>
  queryOptions({
    queryKey: pcKeys.copy(pc, target),
    queryFn: async () => {
      await ports.copies.check(target)
      return true
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
