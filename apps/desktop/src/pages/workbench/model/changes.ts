import { useQueryClient } from '@tanstack/react-query'
import { createContext, useEffect } from 'react'
import type { WorktreeChange } from '@/shared/api'

/**
 * The changes of the worktrees, such as the watch of the engine
 * (`docs/architecture.md`, "Files", "Changes").
 */
export interface ChangeSource {
  /**
   * Watches a worktree before its first read, so that no change is lost
   * between the read and the watch. It is safe to repeat.
   *
   * @returns When the changes of the worktree come; also when the watch
   *   failed, because the reads at the focus of the window and at the show of
   *   a tab then stand for the changes.
   */
  watch: (worktree: string) => Promise<void>
  /**
   * Calls `listener` with each change of a watched worktree.
   *
   * @returns The end of the subscription.
   */
  subscribe: (listener: (change: WorktreeChange) => void) => () => void
}

/** The changes of the worktrees of the page, or none without a watch. */
export const ChangesContext = createContext<ChangeSource | undefined>(undefined)

/** The time after the last change of a worktree before its git status reads again. */
export const STATUS_DELAY = 300

const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf('/')))

/**
 * Whether a change makes a query of the page read again: a folder of the
 * Explorer that a changed path is in, an open file with a changed path, and,
 * when each path can be new, each folder, each file, and each text of
 * `HEAD` of the worktree. The git status reads again later, with
 * {@link STATUS_DELAY}.
 */
export function readsAgain(change: WorktreeChange, key: readonly unknown[]) {
  const { worktree, paths } = change
  const [kind] = key
  if (kind === 'explorer' && key[2] === 'directory')
    return (
      key[3] === worktree &&
      (paths === null || paths.some((path) => parentOf(path) === key[4]))
    )
  if (kind === 'file' || kind === 'document')
    return (
      key[2] === worktree &&
      (paths === null || paths.includes(key[3] as string))
    )
  if (kind === 'head') return key[2] === worktree && paths === null
  return false
}

/**
 * Reads again after each change of a worktree: at once, the folders and
 * the files of {@link readsAgain}; and the git status of the worktree,
 * {@link STATUS_DELAY} after its last change. A read stands for each change
 * before it.
 */
export function useReadAfterChanges(changes: ChangeSource | undefined) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!changes) return
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const stop = changes.subscribe((change) => {
      void queryClient.invalidateQueries({
        predicate: (query) => readsAgain(change, query.queryKey),
      })
      const { worktree } = change
      clearTimeout(timers.get(worktree))
      timers.set(
        worktree,
        setTimeout(() => {
          timers.delete(worktree)
          void queryClient.invalidateQueries({
            predicate: ({ queryKey }) =>
              (queryKey[0] === 'git' && queryKey[1] === worktree) ||
              (queryKey[0] === 'explorer' &&
                queryKey[2] === 'status' &&
                queryKey[3] === worktree),
          })
        }, STATUS_DELAY),
      )
    })
    return () => {
      stop()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [changes, queryClient])
}
