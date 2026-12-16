import {
  acknowledge,
  attachSession,
  detachSession,
  EngineRequestError,
  resizeSession,
  writeSession,
  type SessionInfo,
  type StreamMessage,
  type TerminalPixels,
} from './engine'

/**
 * Where a session sends its screen and its output: the terminal of a tab.
 * Each `done` tells that the terminal took the bytes, so that the engine
 * sends more.
 */
export interface TerminalSink {
  /** Sets the terminal to this size, resets it, and writes the screen bytes. */
  screen: (
    columns: number,
    rows: number,
    bytes: Uint8Array,
    done: () => void,
  ) => void
  /** Writes the next output of the program. */
  output: (data: Uint8Array | string, done: () => void) => void
  /** The size of the session changed: the output after it is for this size. */
  resize: (columns: number, rows: number) => void
  /** The shell ended: the terminal keeps its text and takes no more input. */
  end: (code: number | null, signal: number | null) => void
}

/**
 * A terminal session of the engine, such as an agent that runs its TUI in a
 * worktree. The front end does not know if the engine is local or remote.
 */
export interface TerminalSession {
  folder?: string
  id: string
  /** The title of the tab, for example the agent and the branch. */
  title: string
  /**
   * Sends the screen and the output of the session to `sink`, until the
   * returned function stops it.
   */
  subscribe: (sink: TerminalSink) => () => void
  /**
   * Sends the input of the user to the process. `binary` input has one byte
   * in each character, as an old mouse report.
   */
  write?: (data: string, binary?: boolean) => void
  /** Tells the process the new size of the terminal. */
  resize?: (columns: number, rows: number, pixels?: TerminalPixels) => void
}

/** The requests of a session that the hub sends, which a test can replace. */
export interface SessionRequests {
  attach: (session: string) => Promise<unknown>
  detach: (session: string) => Promise<unknown>
  write: (session: string, data: string, binary: boolean) => Promise<unknown>
  resize: typeof resizeSession
  acknowledge: (bytes: number) => void
}

/** One session of the engine, and the terminals that show it. */
interface Entry {
  session: TerminalSession
  sinks: Set<TerminalSink>
  /** The requests of the session, one after the other, in the order of the user. */
  queue: Promise<void>
  ending: boolean
  ended: boolean
}

const engineRequests: SessionRequests = {
  attach: attachSession,
  detach: detachSession,
  write: writeSession,
  resize: resizeSession,
  acknowledge,
}

/**
 * The client side of the terminal sessions of the engine
 * (docs/architecture.md, "Terminal sessions"): it routes the one stream of
 * the engine to the terminals of each session, and acknowledges each message
 * when all of them took it; a session attaches while a terminal shows it, and
 * detaches when none does; the input and the size of a session go one after
 * the other, in the order of the user; and the sessions attach again after
 * the connection ends.
 */
export class SessionHub {
  private readonly entries = new Map<string, Entry>()
  private readonly requests: SessionRequests
  private readonly endListeners = new Set<(session: string) => void>()

  constructor(requests: SessionRequests = engineRequests) {
    this.requests = requests
  }

  /**
   * Calls `listener` with the id of each session that ends, after its
   * terminals got the end. Returns the function that removes it.
   */
  onEnd(listener: (session: string) => void): () => void {
    this.endListeners.add(listener)
    return () => {
      this.endListeners.delete(listener)
    }
  }

  /** The terminal session of `info`: the same object for the same id. */
  session(info: SessionInfo): TerminalSession {
    const known = this.entries.get(info.id)
    if (known) return known.session
    const id = info.id
    const entry: Entry = {
      sinks: new Set(),
      queue: Promise.resolve(),
      ending: false,
      ended: false,
      session: {
        id,
        title: info.title,
        folder: info.folder,
        subscribe: (sink) => {
          entry.sinks.add(sink)
          if (entry.sinks.size === 1 && !entry.ended) this.attach(entry)
          return () => {
            entry.sinks.delete(sink)
            if (entry.sinks.size === 0 && !entry.ending && !entry.ended)
              this.enqueue(entry, () => this.requests.detach(id))
          }
        },
        write: (data, binary = false) => {
          if (!entry.ended)
            this.enqueue(entry, () => this.requests.write(id, data, binary))
        },
        resize: (columns, rows, pixels) => {
          if (!entry.ended)
            this.enqueue(entry, () =>
              this.requests.resize(id, columns, rows, pixels),
            )
        },
      },
    }
    this.entries.set(id, entry)
    return entry.session
  }

  /** A successful kill can close the tab before the shell actually exits.
   * Older engines send the end only while the session is attached. */
  keepUntilEnd(id: string) {
    const entry = this.entries.get(id)
    if (entry) entry.ending = true
  }

  /** Takes one message of the stream. */
  receive(message: StreamMessage): void {
    const { size } = message
    if ('frame' in message) {
      const { frame } = message
      const sinks = [...(this.entries.get(frame.session)?.sinks ?? [])]
      if (sinks.length === 0) {
        this.requests.acknowledge(size)
        return
      }
      let left = sinks.length
      const done = () => {
        left -= 1
        if (left === 0) this.requests.acknowledge(size)
      }
      for (const sink of sinks) {
        if (frame.kind === 'screen')
          sink.screen(frame.columns, frame.rows, frame.bytes, done)
        else sink.output(frame.bytes, done)
      }
      return
    }
    const { event } = message
    switch (event.event) {
      case 'session.resized': {
        const { session, columns, rows } = event.params
        for (const sink of this.entries.get(session)?.sinks ?? [])
          sink.resize(columns, rows)
        break
      }
      case 'session.ended': {
        const { session, exitCode, signal } = event.params
        this.end(session, exitCode, signal)
        break
      }
      case 'connection.closed':
        // The attachments of the connection are gone: attach again, and the
        // next request opens a new connection.
        for (const entry of this.entries.values())
          if (entry.sinks.size > 0 && !entry.ended) this.attach(entry)
        break
    }
    this.requests.acknowledge(size)
  }

  private attach(entry: Entry) {
    const id = entry.session.id
    this.enqueue(entry, async () => {
      try {
        await this.requests.attach(id)
      } catch (error) {
        // The session ended while no terminal showed it.
        if (error instanceof EngineRequestError && error.code === 'notFound')
          this.end(id, null, null)
      }
    })
  }

  private end(session: string, code: number | null, signal: number | null) {
    const entry = this.entries.get(session)
    if (entry?.ended) return
    // The engine may report an end before the list of a workspace arrives.
    if (entry) {
      entry.ended = true
      for (const sink of entry.sinks) sink.end(code, signal)
    }
    for (const listener of this.endListeners) listener(session)
  }

  private enqueue(entry: Entry, request: () => Promise<unknown>) {
    // A request that failed is not sent again.
    entry.queue = entry.queue.then(request).then(
      () => {},
      () => {},
    )
  }
}
