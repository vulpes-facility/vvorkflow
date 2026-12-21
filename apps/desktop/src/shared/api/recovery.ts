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
 * Whether a probe did not reach the engine: the app core gives
 * `failedPrecondition` when it cannot reach the engine. Each other answer,
 * also a refusal, such as for a peer with no permission for it, comes from
 * the engine.
 */
export const unreachable = (error: unknown): boolean =>
  error instanceof EngineRequestError && error.code === 'failedPrecondition'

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
 * first probe.
 */
export class Recovery {
  private readonly probe: () => Promise<unknown>
  private readonly parts: readonly RecoveryPart[]
  private readonly listeners = new Set<() => void>()
  /** The current run: a new end of the connection ends the earlier one. */
  private run = 0
  private waiting = false

  constructor(probe: () => Promise<unknown>, parts: readonly RecoveryPart[]) {
    this.probe = probe
    this.parts = parts
  }

  /** Takes the event `connection.closed`. */
  closed(): void {
    for (const part of this.parts) part.closed?.()
    void this.recover(++this.run)
  }

  /** For `useSyncExternalStore`: tells each change of `reconnecting`. */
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

  private async recover(run: number) {
    let wait = FIRST_WAIT
    while (!(await this.reaches())) {
      if (run !== this.run) return
      this.setWaiting(true)
      await new Promise((resolve) => setTimeout(resolve, wait))
      if (run !== this.run) return
      wait = Math.min(wait * 2, LONGEST_WAIT)
    }
    if (run !== this.run) return
    this.setWaiting(false)
    for (const part of this.parts) part.restored()
  }

  /** Whether the probe reached the engine, also with a refusal. */
  private async reaches(): Promise<boolean> {
    try {
      await this.probe()
      return true
    } catch (error) {
      return !unreachable(error)
    }
  }

  private setWaiting(waiting: boolean) {
    if (this.waiting === waiting) return
    this.waiting = waiting
    for (const listener of this.listeners) listener()
  }
}
