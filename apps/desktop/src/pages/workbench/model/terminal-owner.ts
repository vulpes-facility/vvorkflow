import type { Repository, SessionInfo } from '@/shared/api'
import { terminalsOf } from './workspace-tabs'

/** Whether `path` is `folder`, or in it, with either separator. */
export function within(path: string, folder: string): boolean {
  return (
    path === folder ||
    path.startsWith(folder.endsWith('/') ? folder : `${folder}/`) ||
    path.startsWith(folder.endsWith('\\') ? folder : `${folder}\\`)
  )
}

/**
 * The keys of the workspaces that a workspace continues when it opens: the
 * keys of the sessions that its saved tabs name, other than its own key, as
 * a workspace of one project that got a workspace file has.
 */
export function continuedKeys(
  state: unknown,
  sessions: readonly SessionInfo[],
  key: string,
): string[] {
  const named = new Set(terminalsOf(state))
  return [
    ...new Set(
      sessions.flatMap(({ id, workspace }) =>
        named.has(id) && workspace && workspace !== key ? [workspace] : [],
      ),
    ),
  ]
}

/** What a window shows its sessions by. */
export interface SessionOwner {
  /** The keys of the workspaces that the window owns. */
  keys: ReadonlySet<string>
  /** The sessions that the saved tabs of its workspace name. */
  named: ReadonlySet<string>
  /** The sessions that the user took out of its workspace. */
  detached: ReadonlySet<string>
  /** The sessions that the user showed in it, and those that it started. */
  shown: ReadonlySet<string>
}

/**
 * Whether a session shows in a window (`docs/architecture/workspaces.md`,
 * "Terminals of a workspace"): a session with a key shows only in the window
 * that owns the workspace of its key, and a session with no key only where
 * the user showed it.
 */
export function showsIn(info: SessionInfo, owner: SessionOwner): boolean {
  if (owner.shown.has(info.id)) return true
  if (owner.detached.has(info.id)) return false
  return info.workspace
    ? owner.keys.has(info.workspace)
    : owner.named.has(info.id)
}

/** The worktree of `worktrees` that holds `path`: the deepest one. */
export function worktreeOf(
  path: string | undefined,
  worktrees: readonly string[],
): string | undefined {
  if (path === undefined) return undefined
  return worktrees
    .filter((worktree) => within(path, worktree))
    .reduce<string | undefined>(
      (deepest, worktree) =>
        deepest && deepest.length >= worktree.length ? deepest : worktree,
      undefined,
    )
}

/**
 * The worktree where a new terminal of a workspace starts: the worktree that
 * the user views, when a project of the workspace has it, or else the
 * current worktree of the first project that opened.
 */
export function terminalWorktree(
  repositories: readonly (
    | Pick<Repository, 'worktrees'>
    | { worktrees: readonly { path: string; current?: boolean }[] }
    | undefined
  )[],
  viewed: string | undefined,
): string | undefined {
  const opened = repositories.filter((repository) => repository !== undefined)
  const shown = worktreeOf(
    viewed,
    opened.flatMap(({ worktrees }) => worktrees.map(({ path }) => path)),
  )
  if (shown) return shown
  const worktrees = opened[0]?.worktrees ?? []
  return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])?.path
}

/**
 * Ends each terminal of `ids`, also after one that fails, as the close of
 * terminal tabs does, and then throws the first failure.
 */
export async function endTerminals(
  ids: readonly string[],
  end: (id: string) => unknown,
) {
  const results = await Promise.allSettled(ids.map(async (id) => end(id)))
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )
  if (failed) throw failed.reason
}
