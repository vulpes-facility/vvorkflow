import { unwatchWorktree, watchWorktree, type WorktreeChange } from './engine'
import type { RecoveryPart } from './recovery'

/** Calls the engine for the watches of the worktrees. */
export interface WatchRequests {
  unwatch?: (worktree: string) => Promise<void>
  watch: (worktree: string) => Promise<void>
}

const engineRequests: WatchRequests = {
  watch: watchWorktree,
  unwatch: unwatchWorktree,
}

/**
 * The watches of the worktrees on the connection of the app core
 * (`docs/architecture.md`, "Files", "Changes"): each worktree is watched
 * once for each connection, before its first read, and again when the
 * engine answers after the connection ends; and each change goes to each
 * listener.
 */
export class WorktreeWatch implements RecoveryPart {
  private readonly requests: WatchRequests
  private reopen?: (worktree?: string) => Promise<void>
  private opening?: Promise<void>
  private connection = 0
  private readonly stopping = new Map<string, Promise<void>>()
  /** The worktrees that the web UI watches, also after a connection ends. */
  private readonly wanted = new Set<string>()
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
    this.wanted.add(worktree)
    // A tab can become visible while the project folders are opening.
    if (this.opening) {
      const connection = this.connection
      return this.opening.then(() => {
        if (connection === this.connection && this.wanted.has(worktree))
          return this.watch(worktree)
      })
    }
    const known = this.watched.get(worktree)
    if (known) return known
    const previous = this.stopping.get(worktree)
    const start = () => this.requests.watch(worktree)
    const watch = (previous ? previous.then(start) : start()).catch(() => {
      if (this.watched.get(worktree) === watch) this.watched.delete(worktree)
    })
    this.watched.set(worktree, watch)
    return watch
  }

  /** Stop obsolete watches in order, including on a rapid switch back. */
  sync(paths: Set<string>): void {
    for (const path of this.wanted)
      if (!paths.has(path)) this.wanted.delete(path)
    for (const [path, started] of this.watched) {
      if (paths.has(path)) continue
      this.watched.delete(path)
      const stopped = started
        .then(() => this.requests.unwatch?.(path))
        .catch(() => {})
        .finally(() => {
          if (this.stopping.get(path) === stopped) this.stopping.delete(path)
        })
      this.stopping.set(path, stopped)
    }
    for (const path of paths) void this.watch(path)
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

  /** Reopen the projects of a changed worktree, or all projects on reconnect. */
  onReopen(reopen: (worktree?: string) => Promise<void>) {
    this.reopen = reopen
    return () => {
      if (this.reopen === reopen) this.reopen = undefined
    }
  }

  /** Takes the event `worktree.changed`. */
  receive(change: WorktreeChange): void {
    if (change.paths === null) void this.reopen?.(change.worktree)
    this.notify(change)
  }

  private notify(change: WorktreeChange) {
    for (const listener of this.listeners) listener(change)
  }

  /** The connection ended, and its watches with it. */
  closed(): void {
    this.connection++
    this.opening = undefined
    this.watched.clear()
  }

  /**
   * A fresh engine has no open folders. Wait for folder.open before the
   * watches and the reads they trigger. Changes during the gap are unknown.
   */
  async restored(): Promise<void> {
    const connection = this.connection
    if (this.reopen) {
      this.opening = this.reopen().catch(() => {})
      await this.opening
      if (connection !== this.connection) return
      this.opening = undefined
    }
    for (const worktree of this.wanted)
      void this.watch(worktree).then(() => {
        if (connection === this.connection && this.wanted.has(worktree))
          this.notify({ worktree, paths: null })
      })
  }
}
