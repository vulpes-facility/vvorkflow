import { watchIde, type EngineEvent } from './engine'
import type { RecoveryPart } from './recovery'

/** An event that an agent caused in the workspace of the window. */
export type IdeEvent = Extract<
  EngineEvent,
  { event: 'ide.open' } | { event: 'session.created' }
>

/** A file or a diff that an agent asks the window to open. */
export type IdeOpen = Extract<IdeEvent, { event: 'ide.open' }>['params']

/**
 * The IDE events of the workspace of the window, on the connection of the
 * app core (`docs/architecture/workbench.md`, "IDE actions of agents"): the
 * window watches its workspace once for each connection, and again when the
 * engine answers after the connection ends, such as after a handover. A
 * window that leaves its workspace for none ends its watch, so that agents
 * no longer open files in it. An engine that refuses the watch, such as one
 * that does not know it, leaves the window with no IDE events and no error.
 */
export class IdeWatch implements RecoveryPart {
  private readonly request: (workspace: string | undefined) => Promise<void>
  private readonly listeners = new Set<(event: IdeEvent) => void>()
  /** The workspace that the window shows, if any. */
  private wanted?: string
  /** The workspace of the last watch on this connection, if any. */
  private watched?: string

  constructor(
    request: (workspace: string | undefined) => Promise<void> = watchIde,
  ) {
    this.request = request
  }

  /**
   * Watches the workspace that the window shows, or none. A new watch on
   * the connection replaces the last one.
   */
  watch(workspace: string | undefined): void {
    this.wanted = workspace
    this.send()
  }

  private send() {
    const workspace = this.wanted
    if (workspace === this.watched) return
    this.watched = workspace
    void this.request(workspace).catch(() => {})
  }

  /**
   * Calls `listener` with each event of the workspace that the window shows.
   *
   * @returns The end of the subscription.
   */
  subscribe(listener: (event: IdeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Takes an event of the stream. */
  receive(event: IdeEvent): void {
    if (this.wanted === undefined || event.params.workspace !== this.wanted)
      return
    for (const listener of this.listeners) listener(event)
  }

  /** The connection ended, and its watch with it. */
  closed(): void {
    this.watched = undefined
  }

  /** The engine answers again: the window watches its workspace again. */
  restored(): void {
    this.send()
  }
}
