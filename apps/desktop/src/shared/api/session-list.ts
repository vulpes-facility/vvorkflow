import type { SessionInfo } from './engine'

/**
 * The terminal sessions of the engine, in the order of their start, for
 * `useSyncExternalStore`. A read replays the changes that came after it
 * started, so that a slow `session.list` neither drops a new session nor
 * brings back one that ended.
 */
export class SessionList {
  private readonly list: () => Promise<readonly SessionInfo[]>
  private readonly listeners = new Set<() => void>()
  private sessions: readonly SessionInfo[] = []
  /** The changes since the start of the current read. */
  private loading?: Map<string, SessionInfo | null>

  constructor(list: () => Promise<readonly SessionInfo[]>) {
    this.list = list
  }

  /** The same list until the next change. */
  get = (): readonly SessionInfo[] => this.sessions

  /** For `useSyncExternalStore`. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** A session started, with its `info`, or ended, with `null`. */
  change = (id: string, info: SessionInfo | null): void => {
    this.loading?.set(id, info)
    const rest = this.sessions.filter((item) => item.id !== id)
    if (!info && rest.length === this.sessions.length) return
    this.set(info ? [...rest, info] : rest)
  }

  /**
   * Reads the list of the engine again.
   *
   * @returns The new list, or none when a later read replaced this one.
   */
  refresh = async (): Promise<readonly SessionInfo[] | undefined> => {
    const changes = new Map<string, SessionInfo | null>()
    this.loading = changes
    try {
      const listed = await this.list()
      if (this.loading !== changes) return
      const live = new Map(listed.map((item) => [item.id, item]))
      for (const [id, info] of changes) {
        if (info) live.set(id, info)
        else live.delete(id)
      }
      const next = [...live.values()]
      this.set(next)
      return next
    } finally {
      if (this.loading === changes) this.loading = undefined
    }
  }

  private set(sessions: readonly SessionInfo[]) {
    this.sessions = sessions
    for (const listener of this.listeners) listener()
  }
}
