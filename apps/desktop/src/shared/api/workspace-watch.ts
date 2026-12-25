import { displayPath } from '../lib/paths/display-path'
import { errorText } from '../lib/error-text'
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

/** Filtered remote files have no writable version. Compare their visible
 * definitions so a refresh can stop even after a new subscription. */
export function sameDefinition(before: Workspace, after: Workspace) {
  if (
    before.key !== after.key ||
    before.file !== after.file ||
    before.version !== after.version
  )
    return false
  if (before.version != null) return true
  return (
    before.projects.length === after.projects.length &&
    before.projects.every((path, index) => path === after.projects[index]) &&
    before.settings.terminalProfile === after.settings.terminalProfile &&
    before.settings.editorWordWrap === after.settings.editorWordWrap &&
    before.settings.editorTabSize === after.settings.editorTabSize &&
    before.settings.editorWhitespace === after.settings.editorWhitespace
  )
}

export function workspaceFailure(key: string, error: unknown) {
  const message = errorText(error)
  return message.replaceAll(key, () => displayPath(key))
}

export function removalMessage(before: Workspace, after: Workspace) {
  const kept = new Set(after.projects)
  const removed = before.projects.filter((project) => !kept.has(project))
  if (!removed.length) return undefined
  return `Another client or an external edit removed these projects from the workspace — ${removed.map(displayPath).join(', ')}. Your edits and terminals remain open.`
}
