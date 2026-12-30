import { acknowledge, type readAgentUsage, type StreamMessage } from './engine'
import type { IdeWatch } from './ide'
import type { Recovery } from './recovery'
import type { SessionHub } from './sessions'
import type { WorktreeWatch } from './worktrees'

/** The parts that take the messages of the stream. */
export interface StreamParts {
  hub: SessionHub
  watch: WorktreeWatch
  recovery: Recovery
  /** The IDE events of the workspace of a workbench window, if it has one. */
  ide?: IdeWatch
  /** Tells the app core the bytes of a message that the web UI took. */
  taken?: (bytes: number) => void
  mailChanged?: () => void
  /** The launch policy or the catalog of the models of the engine changed. */
  launchChanged?: () => void
  usageChanged?: (agent: Parameters<typeof readAgentUsage>[0]) => void
  workspaceChanged?: () => void
}

/**
 * Sends each message of the stream of the app core to its part: a change of
 * a worktree to the watches, the frames and the events of the sessions to
 * the session hub, which tells the app core when the terminals took them,
 * the actions of agents to the IDE watch, and the end of the connection to
 * the recovery, which restores each part.
 */
export function routeStream({
  hub,
  watch,
  recovery,
  ide,
  taken = acknowledge,
  mailChanged,
  launchChanged,
  usageChanged,
  workspaceChanged,
}: StreamParts): (message: StreamMessage) => void {
  return (message) => {
    if ('event' in message) {
      const { event } = message
      if (event.event === 'worktree.changed') {
        const { worktree, paths, listingUnchanged } = event.params
        watch.receive({ worktree, paths: paths ?? null, listingUnchanged })
        taken(message.size)
        return
      }
      if (event.event === 'ide.open' || event.event === 'session.created') {
        ide?.receive(event)
        taken(message.size)
        return
      }
      if (event.event === 'agent.usageChanged') {
        usageChanged?.(event.params.agent)
        taken(message.size)
        return
      }
      if (event.event === 'mail.changed') {
        mailChanged?.()
        taken(message.size)
        return
      }
      if (
        event.event === 'agent.launchPolicyChanged' ||
        event.event === 'agent.catalogChanged'
      ) {
        launchChanged?.()
        taken(message.size)
        return
      }
      if (event.event === 'workspace.changed') {
        workspaceChanged?.()
        taken(message.size)
        return
      }
      if (event.event === 'connection.closed') {
        recovery.closed()
        taken(message.size)
        return
      }
    }
    hub.receive(message)
  }
}
