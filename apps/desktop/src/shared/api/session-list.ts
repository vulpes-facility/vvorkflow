import type { SessionInfo } from './engine'
import { createEmitter } from '../lib/state/emitter'

/**
 * The terminal sessions of the engine, in the order of their start, for
 * `useSyncExternalStore`. A read replays the changes that came after it
 * started, so that a slow `session.list` neither drops a new session nor
 * brings back one that ended.
 */
export class SessionList {
  private readonly list: () => Promise<readonly SessionInfo[]>
  private readonly changed = createEmitter()
  private sessions: readonly SessionInfo[] = []
  /** The changes since the start of the current read. */
  private loading?: Map<string, SessionInfo | null>

  constructor(list: () => Promise<readonly SessionInfo[]>) {
    this.list = list
  }

  /** The same list until the next change. */
  get = (): readonly SessionInfo[] => this.sessions

  /** For `useSyncExternalStore`. */
  subscribe = this.changed.subscribe

  /** A session started, with its `info`, or ended, with `null`. */
  change = (id: string, info: SessionInfo | null): void => {
    this.loading?.set(id, info)
    const rest = this.sessions.filter((item) => item.id !== id)
    if (!info && rest.length === this.sessions.length) return
    this.set(info ? [...rest, info] : rest)
  }

  /** Stage a list read until its owner can publish it. A later read wins. */
  capture() {
    const changes = new Map<string, SessionInfo | null>()
    this.loading = changes
    const current = () => this.loading === changes
    const close = () => {
      if (current()) this.loading = undefined
    }
    const replay = (listed: readonly SessionInfo[]) => {
      const live = new Map(listed.map((item) => [item.id, item]))
      for (const [id, info] of changes) {
        if (info) live.set(id, info)
        else live.delete(id)
      }
      return [...live.values()]
    }
    const commit = (listed: readonly SessionInfo[]) => {
      if (!current()) return
      const next = replay(listed)
      close()
      this.set(next)
      return next
    }
    return { current, close, replay, commit }
  }

  /** Reads the list again, unless a later read replaces this one. */
  refresh = async (): Promise<readonly SessionInfo[] | undefined> => {
    const read = this.capture()
    try {
      return read.commit(await this.list())
    } finally {
      read.close()
    }
  }

  private set(sessions: readonly SessionInfo[]) {
    this.sessions = sessions
    this.changed.emit()
  }
}
