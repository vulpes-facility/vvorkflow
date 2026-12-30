import { useQueryClient } from '@tanstack/react-query'
import { createContext, useEffect } from 'react'
import type { WorktreeChange } from '@/shared/api'
import { readsAgain, readsStatusAgain } from './query-keys'

/**
 * The changes of the worktrees, such as the watch of the engine
 * (`docs/architecture.md`, "Files", "Changes").
 */
export interface ChangeSource {
  /** Keep full watches until this consumer releases them. */
  retain?: (paths: readonly string[]) => () => void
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

/** Paths contain no NUL. A new array for the same rows keeps its watches. */
export function useWorktreeWatches(
  changes: ChangeSource | undefined,
  paths: readonly string[],
) {
  const key = paths.join('\0')
  useEffect(
    () => (key ? changes?.retain?.(key.split('\0')) : undefined),
    [changes, key],
  )
}

/** The time after the last change of a worktree before its git status reads again. */
const STATUS_DELAY = 300

/**
 * Reads again after each change of a worktree of the engine `engine`: at
 * once, the folders and the files of {@link readsAgain}; and the git status
 * of the worktree, {@link STATUS_DELAY} after its last change. A read stands
 * for each change before it.
 */
export function useReadAfterChanges(
  changes: ChangeSource | undefined,
  engine: string,
) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!changes) return
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const stop = changes.subscribe((change) => {
      void queryClient.invalidateQueries({
        predicate: (query) => readsAgain(engine, change, query.queryKey),
      })
      const { worktree } = change
      clearTimeout(timers.get(worktree))
      timers.set(
        worktree,
        setTimeout(() => {
          timers.delete(worktree)
          void queryClient.invalidateQueries({
            predicate: ({ queryKey }) =>
              readsStatusAgain(engine, worktree, queryKey),
          })
        }, STATUS_DELAY),
      )
    })
    return () => {
      stop()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [changes, engine, queryClient])
}
