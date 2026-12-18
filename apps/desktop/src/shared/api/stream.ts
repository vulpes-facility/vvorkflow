import { acknowledge, type readAgentUsage, type StreamMessage } from './engine'
import type { SessionHub } from './sessions'
import type { WorktreeWatch } from './worktrees'

/**
 * Sends each message of the stream of the app core to its part: a change of
 * a worktree to the watches, and the frames and the events of the sessions
 * to the session hub, which tells the app core when the terminals took
 * them. The end of the connection goes to both.
 */
export function routeStream(
  hub: SessionHub,
  watch: WorktreeWatch,
  taken: (bytes: number) => void = acknowledge,
  mailChanged?: () => void,
  usageChanged?: (agent: Parameters<typeof readAgentUsage>[0]) => void,
  workspaceChanged?: () => void,
): (message: StreamMessage) => void {
  return (message) => {
    if ('event' in message) {
      const { event } = message
      if (event.event === 'worktree.changed') {
        const { worktree, paths } = event.params
        watch.receive({ worktree, paths: paths ?? null })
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
      if (event.event === 'workspace.changed') {
        workspaceChanged?.()
        taken(message.size)
        return
      }
      if (event.event === 'connection.closed') {
        workspaceChanged?.()
        mailChanged?.()
        watch.closed()
      }
    }
    hub.receive(message)
  }
}
