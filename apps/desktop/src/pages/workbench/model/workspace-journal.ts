import { createContext } from 'react'
import type {
  EditorSnapshot,
  WorkspaceTabs,
  WorkspaceView,
} from './workspace-tabs'
import { errorText } from '@/shared/lib'

/**
 * Keep only one write in flight. A change during a write needs another
 * snapshot before the window can leave. Each write is of the workspace that
 * is current when it starts, so that a switch during a write gets its own
 * write after it. Never drop an editor on a refusal.
 */
export class WorkspaceJournal {
  private workspace?: WorkspaceView
  private capture?: () => WorkspaceTabs
  private pending?: Promise<boolean>
  private timer?: ReturnType<typeof setTimeout>
  private revision = 0
  private readers = new Map<string, () => EditorSnapshot>()
  private unavailable?: WorkspaceTabs['unavailable']
  expanded?: string[]
  search?: WorkspaceTabs['search']
  detached = new Set<string>()
  private report: (problem?: string) => void = () => {}

  onFailure(report: (problem?: string) => void) {
    this.report = report
  }
  expand(ids: string[]) {
    this.expanded = ids
    this.changed()
  }
  searched(value: WorkspaceTabs['search']) {
    this.search = value
    this.changed()
  }
  detach(ids: Set<string>) {
    this.detached = ids
    this.changed()
  }
  adopt(id: string) {
    this.detached.delete(id)
    this.changed()
  }
  side(key?: string) {
    if (this.workspace?.key !== key) return
    return { expanded: this.expanded, search: this.search }
  }

  activate(
    workspace: WorkspaceView | undefined,
    capture: () => WorkspaceTabs,
    state?: WorkspaceTabs,
  ) {
    clearTimeout(this.timer)
    this.timer = undefined
    this.workspace = workspace
    this.capture = capture
    if (!workspace?.continues) {
      this.readers.clear()
      this.unavailable = state?.unavailable
      this.expanded = state?.expanded
      this.search = state?.search
      this.detached = new Set(state?.detached)
    }
  }
  register(id: string, read: () => EditorSnapshot) {
    this.readers.set(id, read)
    return () => {
      if (this.readers.get(id) === read) this.readers.delete(id)
    }
  }
  snapshot() {
    return this.capture?.()
  }
  editor(id: string) {
    return this.readers.get(id)?.()
  }

  changed = () => {
    if (!this.workspace) return
    this.revision++
    if (this.timer === undefined && !this.pending)
      this.timer = setTimeout(() => {
        void this.flush()
      }, 750)
  }

  flush = (): Promise<boolean> => {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.workspace || !this.capture) return Promise.resolve(true)
    this.pending ??= Promise.resolve().then(async () => {
      try {
        for (;;) {
          const { workspace, capture } = this
          if (!workspace || !capture) break
          const revision = this.revision
          const state = capture()
          if (this.unavailable?.length) state.unavailable = this.unavailable
          if (this.expanded) state.expanded = this.expanded
          if (this.search) state.search = this.search
          if (this.detached.size) state.detached = [...this.detached]
          await workspace.save(workspace.key, state)
          if (revision === this.revision) break
        }
        this.report()
        return true
      } catch (error) {
        this.report(errorText(error))
        return false
      } finally {
        this.pending = undefined
      }
    })
    return this.pending
  }
}
export const JournalContext = createContext<WorkspaceJournal | undefined>(
  undefined,
)
