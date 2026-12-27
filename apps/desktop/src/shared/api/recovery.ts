import { EngineRequestError } from './engine'

/**
 * A part of the web UI that holds something on the connection of the app
 * core, such as the watches of the worktrees or the attachments of the
 * terminals.
 */
export interface RecoveryPart {
  /** The connection ended, and what it held ended too. Sends no request. */
  closed?: () => void
  /** The engine answers again: asks again for what the connection held. */
  restored: () => void
}

/**
 * Whether a probe did not reach the engine: the app core gives `unavailable`
 * when it cannot reach the engine, and the same probe can reach it later.
 */
export const unreachable = (error: unknown): boolean =>
  error instanceof EngineRequestError && error.code === 'unavailable'

/**
 * Whether the app core could not open the connection because one side
 * refuses it (`connectionRefused`), such as an engine of another protocol, a
 * remote engine that refuses the token, or an engine that does not start:
 * each next probe gets the same answer until one side changes, so the
 * recovery stops and shows it. Each other answer, also a refusal such as for
 * a peer with no permission for the probe, comes from an engine that serves
 * the connection.
 */
export const refusedConnection = (error: unknown): boolean =>
  error instanceof EngineRequestError && error.code === 'connectionRefused'

/** The wait after the first probe that does not reach the engine. */
const FIRST_WAIT = 500
/** The longest wait between two probes. */
const LONGEST_WAIT = 10_000

/**
 * The restore of the web UI after the end of the connection of the app core
 * to the engine, in one place (`docs/architecture/protocol.md`, rule 14):
 * each part forgets at once what the connection held, and asks for it again
 * only when a probe reaches the engine. So no part sends its requests while
 * the network is down, and each part comes back with no action of the user.
 * The first probe goes at once, and each next one after a wait that doubles
 * from 0.5 s up to 10 s; a new end of the connection starts again from the
 * first probe. A probe whose connection is refused ({@link refusedConnection})
 * ends the probes with that refusal, which `retry` or a new end of the
 * connection takes away.
 */
export class Recovery {
  private readonly probe: () => Promise<unknown>
  private readonly parts: readonly RecoveryPart[]
  private readonly listeners = new Set<() => void>()
  /** The current run: a new end of the connection ends the earlier one. */
  private run = 0
  private waiting = false
  private refused: unknown = undefined

  constructor(probe: () => Promise<unknown>, parts: readonly RecoveryPart[]) {
    this.probe = probe
    this.parts = parts
  }

  /** Takes the event `connection.closed`. */
  closed(): void {
    for (const part of this.parts) part.closed?.()
    void this.recover(++this.run)
  }

  /** Probes again after a refusal, as at a new end of the connection. */
  retry = (): void => {
    void this.recover(++this.run)
  }

  /** For `useSyncExternalStore`: tells each change of `reconnecting` and `refusal`. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Whether a probe did not reach the engine, and the parts wait for it.
   * A first probe that reaches the engine leaves it false.
   */
  reconnecting = (): boolean => this.waiting

  /**
   * The refusal of the connection that ended the probes, or none: the parts
   * wait for `retry` or for a new end of the connection.
   */
  refusal = (): unknown => this.refused

  private async recover(run: number) {
    let wait = FIRST_WAIT
    for (;;) {
      const outcome = await this.reaches()
      if (run !== this.run) return
      if (outcome.refused !== undefined) {
        this.set(false, outcome.refused)
        return
      }
      if (outcome.reached) break
      this.set(true, undefined)
      await new Promise((resolve) => setTimeout(resolve, wait))
      if (run !== this.run) return
      wait = Math.min(wait * 2, LONGEST_WAIT)
    }
    this.set(false, undefined)
    for (const part of this.parts) part.restored()
  }

  /**
   * Whether the probe reached the engine, also with a refusal of the probe,
   * or the refusal of the connection.
   */
  private async reaches(): Promise<{ reached: boolean; refused?: unknown }> {
    try {
      await this.probe()
      return { reached: true }
    } catch (error) {
      if (refusedConnection(error)) return { reached: false, refused: error }
      return { reached: !unreachable(error) }
    }
  }

  private set(waiting: boolean, refused: unknown) {
    if (this.waiting === waiting && this.refused === refused) return
    this.waiting = waiting
    this.refused = refused
    for (const listener of this.listeners) listener()
  }
}
