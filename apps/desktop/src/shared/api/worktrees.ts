import { watchWorktree, type WorktreeChange } from './engine'

/** Calls the engine for the watches of the worktrees. */
export interface WatchRequests {
  watch: (worktree: string) => Promise<void>
}

const engineRequests: WatchRequests = { watch: watchWorktree }

/**
 * The watches of the worktrees on the connection of the app core
 * (`docs/architecture.md`, "Files", "Changes"): each worktree is watched
 * once for each connection, before its first read, and again after the
 * connection ends; and each change goes to each listener.
 */
export class WorktreeWatch {
  private readonly requests: WatchRequests
  /** The watch of each worktree on this connection. */
  private readonly watched = new Map<string, Promise<void>>()
  private readonly listeners = new Set<(change: WorktreeChange) => void>()

  constructor(requests: WatchRequests = engineRequests) {
    this.requests = requests
  }

  /**
   * Watches a worktree, once for each connection.
   *
   * @returns When the engine watches the worktree; also when the request
   *   failed, because the reads at the focus of the window and at the show
   *   of a tab then stand for the changes. A failed watch is tried again at
   *   the next call.
   */
  watch(worktree: string): Promise<void> {
    const known = this.watched.get(worktree)
    if (known) return known
    const watch = this.requests.watch(worktree).catch(() => {
      if (this.watched.get(worktree) === watch) this.watched.delete(worktree)
    })
    this.watched.set(worktree, watch)
    return watch
  }

  /**
   * Calls `listener` with each change of a watched worktree.
   *
   * @returns The end of the subscription.
   */
  subscribe(listener: (change: WorktreeChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Takes the event `worktree.changed`. */
  receive(change: WorktreeChange): void {
    for (const listener of this.listeners) listener(change)
  }

  /**
   * The connection ended, and its watches with it: each worktree is watched
   * again, and then each path of it can be new, because the changes in
   * between are lost.
   */
  closed(): void {
    const worktrees = [...this.watched.keys()]
    this.watched.clear()
    for (const worktree of worktrees)
      void this.watch(worktree).then(() =>
        this.receive({ worktree, paths: null }),
      )
  }
}
