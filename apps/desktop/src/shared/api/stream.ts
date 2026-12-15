import { acknowledge, type StreamMessage } from './engine'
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
      if (event.event === 'mail.changed') {
        mailChanged?.()
        taken(message.size)
        return
      }
      if (event.event === 'connection.closed') {
        mailChanged?.()
        watch.closed()
      }
    }
    hub.receive(message)
  }
}
