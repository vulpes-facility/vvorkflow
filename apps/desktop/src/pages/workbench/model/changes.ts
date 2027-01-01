import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect } from 'react'
import type { WorktreeChange } from '@/shared/api'
import { readsAgain, readsImageAgain, readsStatusAgain } from './query-keys'

/**
 * The changes of the worktrees, such as the watch of the engine
 * (`docs/architecture.md`, "Files", "Changes").
 */
export interface ChangeSource {
  /** Release any recent search watch when a checkout is hidden. */
  dropSearch?: (paths: readonly string[]) => void
  /** Keep full watches until this consumer releases them. */
  retain?: (paths: readonly string[], use?: 'search') => () => void
  /**
   * Starts a watch once. If it was not already active, calls afterStart
   * when the watch becomes active. A caller that reads immediately can
   * then check for changes it could have missed.
   *
   * @returns When the changes of the worktree come; also when the watch
   *   failed, because the reads at the focus of the window and at the show of
   *   a tab then stand for the changes.
   */
  watch: (worktree: string, afterStart?: () => void) => Promise<void>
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
  use?: 'search',
) {
  const key = paths.join('\0')
  useEffect(
    () => (key ? changes?.retain?.(key.split('\0'), use) : undefined),
    [changes, key, use],
  )
}

/**
 * Let the first answer use the disk before the status of every other
 * checkout competes with it. A settled search keeps its entire scope.
 */
export function useSearchWatches(paths: readonly string[], waiting: boolean) {
  useWorktreeWatches(
    useContext(ChangesContext),
    waiting ? paths.slice(0, 1) : paths,
    'search',
  )
}

/**
 * The time after the last change before the reads that wait for a pause: the
 * git status of a worktree, and the state of an image.
 */
const PAUSE = 300

/**
 * Reads again after each change of a worktree of the engine `engine`, until
 * the return. A read stands for each change before it.
 *
 * - The folders and the files of {@link readsAgain} read at once.
 * - The git status of the worktree reads {@link PAUSE} after its last change.
 * - An image reads {@link PAUSE} after the last change of its file. So a
 *   program that writes the file in many steps gives it one new state, and
 *   the last one shows until then.
 */
export function readAfterChanges(
  changes: ChangeSource,
  engine: string,
  queryClient: QueryClient,
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const afterPause = (id: string, read: () => void) => {
    clearTimeout(timers.get(id))
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id)
        read()
      }, PAUSE),
    )
  }
  const stop = changes.subscribe((change) => {
    void queryClient.invalidateQueries({
      predicate: (query) => readsAgain(engine, change, query.queryKey),
    })
    const { worktree } = change
    afterPause(worktree, () => {
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          readsStatusAgain(engine, worktree, queryKey),
      })
    })
    const images = queryClient.getQueryCache().findAll({
      predicate: ({ queryKey }) => readsImageAgain(engine, change, queryKey),
    })
    for (const { queryHash, queryKey } of images)
      afterPause(queryHash, () => {
        void queryClient.invalidateQueries({ queryKey, exact: true })
      })
  })
  return () => {
    stop()
    for (const timer of timers.values()) clearTimeout(timer)
  }
}

/** Reads again after the changes of the page ({@link readAfterChanges}). */
export function useReadAfterChanges(
  changes: ChangeSource | undefined,
  engine: string,
) {
  const queryClient = useQueryClient()
  useEffect(
    () => changes && readAfterChanges(changes, engine, queryClient),
    [changes, engine, queryClient],
  )
}
