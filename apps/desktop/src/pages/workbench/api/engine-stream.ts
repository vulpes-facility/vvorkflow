import {
  openStream,
  routeStream,
  SessionHub,
  unwatchWorktree,
  watchWorktree,
  WorktreeWatch,
} from '@/shared/api'

/** The terminal sessions of the engine, on the stream of the app core. */
export const sessionHub = new SessionHub()

/**
 * The watches of the open worktrees. A watch starts after the stream, so
 * that no change of the worktree is lost.
 */
export const worktreeWatch = new WorktreeWatch({
  unwatch: unwatchWorktree,
  watch: async (worktree) => {
    await openEngineStream()
    await watchWorktree(worktree)
  },
})

let opened: Promise<void> | undefined

/**
 * Opens the stream of the app core once for the app: its frames and its
 * events go to the sessions and to the watches. A stream that fails to open
 * opens again at the next call.
 */
export function openEngineStream(): Promise<void> {
  opened ??= openStream(routeStream(sessionHub, worktreeWatch)).catch(
    (error: unknown) => {
      opened = undefined
      throw error
    },
  )
  return opened
}
