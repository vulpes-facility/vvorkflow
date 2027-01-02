import {
  acknowledge,
  attachSession,
  clearSession,
  detachSession,
  EngineRequestError,
  hideSession,
  killSession,
  resizeSession,
  writeSession,
  type SessionInfo,
  type SessionShell,
  type StreamMessage,
  type TerminalPixels,
} from './engine'
import { pasteSessionImage, type ImagePaste } from './session-images'
import { counted } from '../lib/plural'
import { createEmitter } from '../lib/state/emitter'
import type { RecoveryPart } from './recovery'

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
  /** Draw passive output without answering queries from the program. */
  output: (
    data: Uint8Array | string,
    done: () => void,
    passive?: boolean,
  ) => void
  /** The size of the session changed: the output after it is for this size. */
  resize: (columns: number, rows: number) => void
  /** Clear only this view when an earlier engine lacks session.clear. */
  clear?: () => void
  /** Input is paused until the user acknowledges the loss. */
  inputError?: (message: string | undefined) => void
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
   * An agent launched the session, so its tab opens in the background
   * (`docs/architecture/workbench.md`, "IDE actions of agents").
   */
  fromAgent?: boolean
  /**
   * The command language of the program of the session, which the engine
   * tells and which never changes, or none from an earlier engine
   * (`docs/architecture/terminals.md`, "Dropped paths").
   */
  shell?: SessionShell
  /**
   * The release of the earlier engine on the same computer that runs the
   * session, or none for a session of the engine of the window
   * (`docs/architecture/engine.md`, "Engine versions").
   */
  engineVersion?: string
  /** Ask the engine to keep this much history on the next screen. */
  setScrollback?: (lines: number) => void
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
  /** A clipboard read belongs to the current attachment only. */
  onInputReset?: (cancel: () => void) => () => void
  pasteImage?: (png: Blob, paste: ImagePaste) => Promise<void>
  /** Clear the shared screen while the session is live. */
  clear?: () => void
  /** Accept only new input. Never resend a failed write. */
  resumeInput?: () => void
  /** Tells the process the new size of the terminal. */
  resize?: (columns: number, rows: number, pixels?: TerminalPixels) => void
  /**
   * Tells whether the terminal of `sink` shows. While none of the terminals
   * of the session shows, the session sends no output, but each title of the
   * program, a snapshot before a query that no other terminal answers, and
   * its screen before its end; when one shows again, it sends its screen.
   */
  setShown?: (sink: TerminalSink, shown: boolean) => void
}

/** The requests of a session that the hub sends, which a test can replace. */
export interface SessionRequests {
  attach: (session: string, scrollback?: number) => Promise<unknown>
  detach: (session: string) => Promise<unknown>
  hide: (session: string) => Promise<unknown>
  write: (session: string, data: string, binary: boolean) => Promise<unknown>
  pasteImage?: typeof pasteSessionImage
  kill: typeof killSession
  clear: typeof clearSession
  resize: typeof resizeSession
  acknowledge: (bytes: number) => void
}

/** One session of the engine, and the terminals that show it. */
interface Entry {
  scrollback?: number
  session: TerminalSession
  /** Each terminal, and the `done` of each frame that it did not take yet. */
  sinks: Map<TerminalSink, Set<() => void>>
  /** The terminals that do not show. */
  hiddenSinks: Set<TerminalSink>
  /** The hub asked the engine to hide the session. */
  hidden: boolean
  writes: Promise<void>
  sizes: Promise<void>
  nextWrite?: { data: string; binary: boolean; bytes: number }
  nextSize?: { columns: number; rows: number; pixels?: TerminalPixels }
  pendingBytes: number
  generation: number
  reset: ReturnType<typeof createEmitter<[]>>
  inputError?: string
  ending?: Promise<void>
  ended: boolean
}

const engineRequests: SessionRequests = {
  attach: attachSession,
  detach: detachSession,
  hide: hideSession,
  write: writeSession,
  pasteImage: pasteSessionImage,
  kill: killSession,
  clear: clearSession,
  resize: resizeSession,
  acknowledge,
}

/**
 * The client side of the terminal sessions of the engine
 * (docs/architecture.md, "Terminal sessions"): it routes the one stream of
 * the engine to the terminals of each session, and acknowledges each message
 * when each of them took it or stopped, so that a terminal that goes away
 * never stops the stream; a session attaches while a terminal shows it, and
 * detaches when none does. Each session sends input in order, independently
 * of size changes. The sessions attach again when the engine answers after
 * the connection ends. The hub forgets a session that ended once no terminal
 * shows it, also one that ended during a loss of the connection.
 */
export class SessionHub implements RecoveryPart {
  private readonly encoder = new TextEncoder()
  private readonly entries = new Map<string, Entry>()
  private readonly requests: SessionRequests
  private readonly ends = createEmitter<[session: string]>()

  constructor(requests: SessionRequests = engineRequests) {
    this.requests = requests
  }

  /**
   * Calls `listener` with the id of each session that ends, after its
   * terminals got the end. Returns the function that removes it.
   */
  onEnd(listener: (session: string) => void): () => void {
    return this.ends.subscribe(listener)
  }

  /**
   * The terminal session of `info`: the same object for the same id, so that
   * its terminals and its attachment stay. Each new list gives it the
   * release of the earlier engine that runs it, or none, as after a handover
   * of the primary engine. The list is the state of the page, and the page
   * calls this as it renders, so each render reads the release of its list.
   */
  session(info: SessionInfo): TerminalSession {
    const known = this.entries.get(info.id)
    if (known) {
      known.session.engineVersion = info.engineVersion ?? undefined
      return known.session
    }
    const id = info.id
    const reset = createEmitter<[]>()
    const entry: Entry = {
      reset,
      sinks: new Map(),
      hiddenSinks: new Set(),
      hidden: false,
      writes: Promise.resolve(),
      sizes: Promise.resolve(),
      pendingBytes: 0,
      generation: 0,
      ended: false,
      session: {
        id,
        title: info.title,
        folder: info.folder,
        fromAgent: Boolean(info.launched),
        shell: info.shell ?? undefined,
        engineVersion: info.engineVersion ?? undefined,
        setScrollback: (lines) => {
          if (entry.scrollback === lines) return
          entry.scrollback = lines
          if (
            entry.sinks.size &&
            !entry.hidden &&
            !entry.ending &&
            !entry.ended
          )
            this.attach(entry)
        },
        subscribe: (sink) => {
          if (!entry.sinks.has(sink)) entry.sinks.set(sink, new Set())
          if (entry.inputError) sink.inputError?.(entry.inputError)
          if (entry.sinks.size === 1 && !entry.ended) {
            entry.hidden = false
            this.attach(entry)
          } else this.showOrHide(entry)
          return () => {
            const untaken = entry.sinks.get(sink)
            if (!untaken) return
            entry.sinks.delete(sink)
            entry.hiddenSinks.delete(sink)
            if (entry.sinks.size === 0 && entry.ended) this.forget(entry)
            else if (entry.sinks.size === 0 && !entry.ending) {
              entry.reset.emit()
              entry.hidden = false
              this.barrier(entry, () => this.requests.detach(id))
            } else if (entry.sinks.size) this.showOrHide(entry)
            // A terminal that stops takes no more: its frames count as taken.
            for (const done of [...untaken]) done()
          }
        },
        write: (data, binary = false) => {
          if (!entry.ended && !entry.inputError && data)
            this.write(entry, data, binary)
        },
        onInputReset: reset.subscribe,
        pasteImage: async (png, paste) => {
          // A path must not overtake a key already on the way to the PTY.
          await entry.writes
          paste.signal.throwIfAborted()
          if (
            !this.requests.pasteImage ||
            entry.ended ||
            entry.ending ||
            entry.hidden ||
            !entry.sinks.size ||
            entry.inputError
          )
            throw new Error('This terminal cannot take an image now.')
          await this.requests.pasteImage(id, png, paste)
        },
        setShown: (sink, shown) => {
          if (!entry.sinks.has(sink)) return
          if (shown) entry.hiddenSinks.delete(sink)
          else entry.hiddenSinks.add(sink)
          this.showOrHide(entry)
        },
        clear: () => {
          if (entry.ended || entry.ending) return
          this.barrier(entry, async () => {
            if (entry.ended) return
            try {
              await this.requests.clear(id)
            } catch (error) {
              // Only the fixed answer of the primary for an earlier engine
              // that does not know the method permits a local clear. Never
              // hide a denial or an ambiguous failure.
              if (
                !entry.ended &&
                error instanceof EngineRequestError &&
                error.code === 'failedPrecondition'
              )
                for (const sink of entry.sinks.keys()) sink.clear?.()
            }
          })
        },
        resumeInput: () => {
          if (!entry.inputError || entry.ended) return
          entry.inputError = undefined
          for (const sink of entry.sinks.keys()) sink.inputError?.(undefined)
        },
        resize: (columns, rows, pixels) => {
          if (entry.ended) return
          if (entry.nextSize) {
            Object.assign(entry.nextSize, { columns, rows, pixels })
            return
          }
          const size = { columns, rows, pixels }
          entry.nextSize = size
          entry.sizes = entry.sizes
            .then(async () => {
              if (entry.nextSize === size) entry.nextSize = undefined
              if (!entry.ended)
                await this.requests.resize(
                  id,
                  size.columns,
                  size.rows,
                  size.pixels,
                )
            })
            .catch(() => {})
        },
      },
    }
    this.entries.set(id, entry)
    return entry.session
  }

  /**
   * The final screen can arrive before the answer to the kill. Skip its
   * restore only here. Older engines still need the attachment for the end.
   */
  kill(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return this.requests.kill(id)
    if (!entry.ending) entry.reset.emit()
    entry.ending ??= this.requests.kill(id).catch((error: unknown) => {
      entry.ending = undefined
      // A refused close leaves the tab open. Recover any skipped screen.
      if (!entry.ended) {
        if (entry.sinks.size === 0)
          this.barrier(entry, () => this.requests.detach(id))
        else {
          this.attach(entry)
          if (entry.hidden) this.hide(entry)
        }
      }
      throw error
    })
    return entry.ending
  }

  /** Takes one message of the stream. */
  receive(message: StreamMessage): void {
    const { size } = message
    if ('frame' in message) {
      const { frame } = message
      const entry = this.entries.get(frame.session)
      if (!entry?.sinks.size || (entry.ending && frame.kind === 'screen')) {
        this.requests.acknowledge(size)
        return
      }
      const sinks = [...entry.sinks]
      // Only the first terminal answers the queries of the program.
      const [[responder]] = sinks
      let left = sinks.length
      for (const [sink, untaken] of sinks) {
        // Each terminal takes the frame once: with `done`, or when it stops.
        const done = () => {
          if (!untaken.delete(done)) return
          left -= 1
          if (left === 0) this.requests.acknowledge(size)
        }
        untaken.add(done)
        if (frame.kind === 'screen')
          sink.screen(frame.columns, frame.rows, frame.bytes, done)
        else sink.output(frame.bytes, done, frame.passive || sink !== responder)
      }
      return
    }
    const { event } = message
    switch (event.event) {
      case 'session.resized': {
        const { session, columns, rows } = event.params
        for (const sink of this.entries.get(session)?.sinks.keys() ?? [])
          sink.resize(columns, rows)
        break
      }
      case 'session.ended': {
        const { session, exitCode, signal } = event.params
        this.end(session, exitCode, signal)
        break
      }
      case 'session.detached':
        this.detached(event.params.sessions)
        break
    }
    this.requests.acknowledge(size)
  }

  /**
   * The connection ended, and its attachments with it. The engine may have
   * lost the input that it did not confirm: that input pauses.
   */
  closed(): void {
    for (const entry of this.entries.values()) {
      if (entry.ended) continue
      if (entry.pendingBytes) this.pauseInput(entry)
      else entry.reset.emit()
    }
  }

  /**
   * The primary engine lost its connection to the earlier engine of these
   * sessions, and their attachments with it, while the connection of the app
   * core stays: only they pause their input and attach again, as after
   * {@link closed} and {@link restored}. An attach of a session whose engine
   * stopped tells that it ended.
   */
  private detached(sessions: readonly string[]): void {
    for (const id of sessions) {
      const entry = this.entries.get(id)
      if (!entry || entry.ended) continue
      if (entry.pendingBytes) this.pauseInput(entry)
      else entry.reset.emit()
      if (entry.sinks.size === 0) continue
      this.attach(entry)
      if (entry.hidden) this.hide(entry)
    }
  }

  /**
   * The engine answers again: each session that shows attaches again, and
   * its attach tells if it ended. A session that no terminal shows and that
   * the new list does not name ended during the loss, with no end event: the
   * hub forgets it.
   *
   * @param listed The sessions of the engine now, when the probe read them.
   */
  restored(listed?: readonly SessionInfo[]): void {
    const live = listed && new Set(listed.map((each) => each.id))
    for (const entry of this.entries.values()) {
      const shown = entry.sinks.size > 0
      if (shown && !entry.ended) {
        this.attach(entry)
        if (entry.hidden) this.hide(entry)
      } else if (!shown && live && !live.has(entry.session.id))
        this.forget(entry)
    }
  }

  private attach(entry: Entry) {
    const id = entry.session.id
    this.barrier(entry, async () => {
      try {
        await this.requests.attach(id, entry.scrollback)
      } catch (error) {
        // The session ended while no terminal showed it.
        if (error instanceof EngineRequestError && error.code === 'notFound')
          this.end(id, null, null)
      }
    })
  }

  /**
   * Hides the session when none of its terminals shows, and attaches it again
   * when one shows again, so that the screen comes.
   */
  private showOrHide(entry: Entry) {
    const hidden =
      entry.sinks.size > 0 &&
      [...entry.sinks.keys()].every((sink) => entry.hiddenSinks.has(sink))
    if (entry.ended || hidden === entry.hidden) return
    entry.hidden = hidden
    if (hidden) entry.reset.emit()
    if (hidden) this.hide(entry)
    else this.attach(entry)
  }

  /** An engine of an earlier version keeps the session attached. */
  private hide(entry: Entry) {
    const id = entry.session.id
    this.barrier(entry, () => this.requests.hide(id))
  }

  private end(session: string, code: number | null, signal: number | null) {
    const entry = this.entries.get(session)
    if (entry?.ended) return
    // The engine may report an end before the list of a workspace arrives.
    if (entry) {
      entry.ended = true
      entry.reset.emit()
      entry.session.clear = undefined
      entry.pendingBytes = 0
      entry.inputError = undefined
      for (const sink of entry.sinks.keys()) sink.end(code, signal)
      if (entry.sinks.size === 0) this.forget(entry)
    }
    this.ends.emit(session)
  }

  /** Drops a session that ended, once no terminal shows it. */
  private forget(entry: Entry) {
    const id = entry.session.id
    if (this.entries.get(id) === entry) this.entries.delete(id)
  }

  private write(entry: Entry, data: string, binary: boolean) {
    const bytes = binary ? data.length : this.encoder.encode(data).length
    entry.pendingBytes += bytes
    // Bound unconfirmed input by the same limit as the engine's queue.
    if (entry.pendingBytes > 1024 * 1024) {
      this.pauseInput(entry)
      return
    }
    const tail = entry.nextWrite
    if (tail && tail.binary === binary) {
      tail.data += data
      tail.bytes += bytes
      return
    }
    const batch = { data, binary, bytes }
    entry.nextWrite = batch
    const generation = entry.generation
    entry.writes = entry.writes.then(async () => {
      if (entry.nextWrite === batch) entry.nextWrite = undefined
      if (entry.ended || generation !== entry.generation) return
      try {
        await this.requests.write(entry.session.id, batch.data, batch.binary)
        if (!entry.ended && generation === entry.generation)
          entry.pendingBytes -= batch.bytes
      } catch {
        if (!entry.ended && generation === entry.generation)
          this.pauseInput(entry)
      }
    })
  }

  private pauseInput(entry: Entry) {
    // Discard even a queued Enter. The previous write may have reached the
    // PTY despite a lost reply. Do not echo input, which can be a password.
    entry.generation++
    entry.reset.emit()
    entry.nextWrite = undefined
    entry.inputError = `Input paused. The engine did not confirm ${counted(entry.pendingBytes, 'byte')}. Check the command before you continue.`
    entry.pendingBytes = 0
    for (const sink of entry.sinks.keys()) sink.inputError?.(entry.inputError)
  }

  private barrier(entry: Entry, request: () => Promise<unknown>) {
    // Attach, detach and clear separate batches and wait for both streams. Neither
    // a resize nor a write can cross one of these operations.
    entry.nextWrite = undefined
    entry.nextSize = undefined
    const done = Promise.all([entry.writes, entry.sizes])
      .then(request)
      .then(
        () => {},
        () => {},
      )
    entry.writes = done
    entry.sizes = done
  }
}
