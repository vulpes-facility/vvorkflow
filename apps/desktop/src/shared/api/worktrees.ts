import { unwatchWorktree, watchWorktree, type WorktreeChange } from './engine'
import type { RecoveryPart } from './recovery'
import { createEmitter } from '../lib/state/emitter'

/** Calls the engine for the watches of the worktrees. */
export interface WatchRequests {
  unwatch?: (worktree: string) => Promise<void>
  watch: (worktree: string, registrationsOnly?: boolean) => Promise<void>
}

// Avoid tearing down and rebuilding a watch while a row toggles or the
// user switches from one consumer to another.
const RELEASE_DELAY = 750
// Leave room for other requests while Search opens a large repository.
const PARALLEL_STARTS = 4
type Scope = 'files' | 'registrations'

const engineRequests: WatchRequests = {
  watch: watchWorktree,
  unwatch: unwatchWorktree,
}

/**
 * The watches of the worktrees on the connection of the app core
 * (`docs/architecture.md`, "Files", "Changes"): each worktree is watched
 * before its first read, and again when the
 * engine answers after the connection ends; and each change goes to each
 * listener.
 */
export class WorktreeWatch implements RecoveryPart {
  private readonly requests: WatchRequests
  private starting = 0
  private readonly queue: (() => void)[] = []
  private reopen?: (worktree?: string) => Promise<void>
  private opening?: Promise<void>
  private connection = 0
  private readonly stopping = new Map<string, Promise<void>>()
  /** The worktrees that the web UI watches, also after a connection ends. */
  private readonly wanted = new Map<string, Scope>()
  private readonly readers = new Map<string, number>()
  private readonly releasing = new Map<string, ReturnType<typeof setTimeout>>()
  /** One anchor per repository on desktop. Android supplies its exact set instead. */
  private anchors?: ReadonlySet<string>
  /** The watch of each worktree on this connection. */
  private readonly watched = new Map<
    string,
    { scope: Scope; ready: Promise<void> }
  >()
  private readonly changes = createEmitter<[change: WorktreeChange]>()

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
    const ready = this.start(worktree, 'files')
    if (this.anchors && !this.readers.has(worktree)) this.releaseSoon(worktree)
    return ready
  }

  /** Each view keeps its own watches, even when a different view closes. */
  retain(paths: readonly string[]): () => void {
    const trees = new Set(paths)
    for (const path of trees) {
      this.cancelRelease(path)
      this.readers.set(path, (this.readers.get(path) ?? 0) + 1)
      void this.watch(path)
    }
    return () => {
      for (const path of trees) {
        const count = this.readers.get(path) ?? 0
        if (count > 1) this.readers.set(path, count - 1)
        else {
          this.readers.delete(path)
          if (this.wanted.has(path)) this.releaseSoon(path)
        }
      }
    }
  }

  private cancelRelease(path: string) {
    clearTimeout(this.releasing.get(path))
    this.releasing.delete(path)
  }

  private releaseSoon(path: string) {
    this.cancelRelease(path)
    this.releasing.set(
      path,
      setTimeout(() => {
        this.releasing.delete(path)
        if (this.anchors?.has(path)) void this.start(path, 'registrations')
        else this.stop(path)
      }, RELEASE_DELAY),
    )
  }

  private start(worktree: string, scope: Scope): Promise<void> {
    this.wanted.set(worktree, scope)
    const connection = this.connection
    const current = () =>
      connection === this.connection && this.wanted.get(worktree) === scope
    // A tab can become visible while the project folders are opening.
    if (this.opening) {
      return this.opening.then(() => {
        if (current()) return this.start(worktree, scope)
      })
    }
    const known = this.watched.get(worktree)
    if (known?.scope === scope) return known.ready
    const previous = known?.ready ?? this.stopping.get(worktree)
    const send = async () => {
      if (previous) await previous
      if (this.starting >= PARALLEL_STARTS)
        await new Promise<void>((resolve) => this.queue.push(resolve))
      else this.starting++
      try {
        if (current())
          await this.requests.watch(worktree, scope === 'registrations')
      } finally {
        const next = this.queue.shift()
        if (next) next()
        else this.starting--
      }
    }
    const ready = send().catch(() => {
      if (this.watched.get(worktree)?.ready === ready)
        this.watched.delete(worktree)
    })
    this.watched.set(worktree, { scope, ready })
    return ready
  }

  private stop(path: string) {
    this.cancelRelease(path)
    this.wanted.delete(path)
    const started = this.watched.get(path)
    if (!started) return
    const connection = this.connection
    this.watched.delete(path)
    const stopped = started.ready
      .then(() => {
        if (connection === this.connection) return this.requests.unwatch?.(path)
      })
      .catch(() => {})
      .finally(() => {
        if (this.stopping.get(path) === stopped) this.stopping.delete(path)
      })
    this.stopping.set(path, stopped)
  }

  /**
   * Remove obsolete watches immediately. With anchors, only active readers
   * need the files. Otherwise the caller wants each path in full.
   */
  sync(paths: ReadonlySet<string>, anchors?: ReadonlySet<string>): void {
    this.anchors = anchors
    for (const path of this.wanted.keys()) if (!paths.has(path)) this.stop(path)
    for (const path of paths) {
      if (!anchors || this.readers.has(path) || this.releasing.has(path)) {
        void this.start(path, 'files')
      } else if (anchors.has(path)) void this.start(path, 'registrations')
      else if (this.wanted.has(path)) this.stop(path)
    }
  }

  /**
   * Calls `listener` with each change of a watched worktree.
   *
   * @returns The end of the subscription.
   */
  subscribe(listener: (change: WorktreeChange) => void): () => void {
    return this.changes.subscribe(listener)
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
    this.changes.emit(change)
  }

  /** The connection ended, and its watches with it. */
  closed(): void {
    this.connection++
    this.opening = undefined
    this.watched.clear()
    this.stopping.clear()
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
    for (const [worktree, scope] of this.wanted)
      void this.start(worktree, scope).then(() => {
        if (
          connection === this.connection &&
          this.wanted.get(worktree) === scope
        )
          this.notify({ worktree, paths: null })
      })
  }
}
