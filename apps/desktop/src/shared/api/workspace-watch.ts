import { watchWorkspace, type Workspace } from './engine'

interface Subscription {
  key: string
  update: (workspace: Workspace) => void
  failed: (error: unknown) => void
}

/** One workspace per connection. Order switches and coalesce events that
 * arrive during a read, including a reconnect before the reply. */
export class WorkspaceWatch {
  private current?: Subscription
  private pending = false
  private reading = false
  private readonly read: typeof watchWorkspace

  constructor(read = watchWorkspace) {
    this.read = read
  }

  subscribe(subscription: Subscription) {
    this.current = subscription
    this.changed()
    return () => {
      if (this.current === subscription) this.current = undefined
    }
  }

  changed = () => {
    this.pending = true
    if (!this.reading) void this.refresh()
  }

  private async refresh() {
    this.reading = true
    try {
      while (this.current && this.pending) {
        this.pending = false
        const target = this.current
        try {
          const workspace = await this.read(target.key)
          if (target !== this.current || this.pending) continue
          if (workspace.key !== target.key)
            throw new Error(
              'The workspace path now points to a different location.',
            )
          target.update(workspace)
        } catch (error) {
          if (target === this.current && !this.pending) target.failed(error)
        }
      }
    } finally {
      this.reading = false
    }
  }
}

export const legacyWorkspaceMessage =
  'This engine does not update projects and settings automatically. Reopen the workspace to see changes.'

export function removalMessage(before: Workspace, after: Workspace) {
  const kept = new Set(after.projects)
  const removed = before.projects.filter((project) => !kept.has(project))
  if (!removed.length) return undefined
  return `Another client or an external edit removed these projects from the workspace — ${removed.join(', ')}. Your edits and terminals remain open.`
}
