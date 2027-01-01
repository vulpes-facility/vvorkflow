import { createContext } from 'react'
import { sameDraft } from './editor-documents'
import {
  forReview,
  hasDraft,
  selectDrafts,
  type Draft,
} from './workspace-drafts'
import type {
  EditorSnapshot,
  WorkspaceTab,
  WorkspaceTabs,
  WorkspaceView,
} from './workspace-tabs'
import { createEmitter, errorText } from '@/shared/lib'

/**
 * Whether two values of the saved state are the same: the same items in the
 * same order, and the same fields in any order. A field that is undefined is
 * the same as no field, as in the JSON of the file.
 */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].every((key) => same(left[key], right[key]))
}

/** The time from the first change to its backup, and between two backups. */
const INTERVAL = 750

/**
 * Keep only one write in flight, and start a backup at most once in each
 * interval: a change during a timed write waits for the next interval. A
 * flush, before the window leaves, writes the changes during its write at
 * once. Each write is of the workspace that is current when it starts, so
 * that a switch during a write gets its own write after it. Never drop an
 * editor on a refusal. The state of the side bar is a change only when it
 * differs, so a view that reports the state that it restored writes nothing.
 */
export class WorkspaceJournal {
  private workspace?: WorkspaceView
  private capture?: () => WorkspaceTabs
  private pending?: Promise<boolean>
  private timer?: ReturnType<typeof setTimeout>
  private revision = 0
  /** A flush waits for the write in flight: it writes until no change is left. */
  private urgent = false
  private readers = new Map<string, () => EditorSnapshot>()
  private unavailable?: WorkspaceTabs['unavailable']
  private readonly recovery = createEmitter()
  private discarding?: WorkspaceTab
  expanded?: string[]
  search?: WorkspaceTabs['search']
  detached = new Set<string>()
  private report: (problem?: string) => void = () => {}

  onFailure(report: (problem?: string) => void) {
    this.report = report
  }

  subscribeRecovery = this.recovery.subscribe

  /** Only the window that has activated this workspace can show its drafts. */
  missing(key: string | undefined) {
    return key && this.workspace?.key === key ? this.unavailable : undefined
  }

  /** Keep the exact backup when a live edit prevents its restore. */
  keepDraft(worktree: string, path: string, editor: EditorSnapshot) {
    const draft = editor.draft
    if (!this.workspace || !draft) return
    const before = this.unavailable ?? []
    if (
      before.some(
        (tab) =>
          hasDraft(tab) &&
          tab.worktree === worktree &&
          tab.path === path &&
          sameDraft(draft, tab.editor.draft),
      )
    )
      return
    this.unavailable = [
      ...before,
      { kind: 'file', worktree, path, editor, reviewOnly: true },
    ]
    this.changed()
    this.recovery.emit()
  }

  /** A new panel must hold the draft before it leaves Review drafts. */
  restoreMissing(
    key: string,
    worktrees: readonly string[],
    open: (tab: Draft) => boolean,
  ) {
    const before = this.missing(key)
    if (!before?.length || this.discarding) return
    const { edits, unavailable } = selectDrafts(before, new Set(worktrees))
    if (!edits.size) return
    for (const tab of edits.values()) {
      if (!open(tab)) unavailable.push(forReview(tab))
    }
    this.unavailable = unavailable
    this.changed()
    this.recovery.emit()
  }

  /** The draft stays in the view until a write without it succeeds. */
  async discard(key: string, tab: WorkspaceTab) {
    const before = this.missing(key)
    if (!before?.includes(tab) || this.discarding) return false
    this.discarding = tab
    this.changed()
    const saved = await this.flush()
    this.discarding = undefined
    const current = this.missing(key)
    if (!saved || !current?.includes(tab)) return false
    this.unavailable = current.filter((entry) => entry !== tab)
    this.recovery.emit()
    return true
  }
  expand(ids: string[]) {
    if (same(ids, this.expanded)) return
    this.expanded = ids
    this.changed()
  }
  searched(value: WorkspaceTabs['search']) {
    if (same(value, this.search)) return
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
    this.recovery.emit()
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
    this.arm()
  }

  private arm() {
    if (this.timer === undefined && !this.pending)
      this.timer = setTimeout(() => {
        void this.write()
      }, INTERVAL)
  }

  /** Writes now, and again until no change is left: before the window leaves. */
  flush = (): Promise<boolean> => {
    this.urgent = true
    return this.write()
  }

  private write(): Promise<boolean> {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.workspace || !this.capture) {
      this.urgent = false
      return Promise.resolve(true)
    }
    this.pending ??= Promise.resolve().then(async () => {
      let written = this.revision
      let saved = false
      try {
        for (;;) {
          const { workspace, capture } = this
          if (!workspace || !capture) break
          written = this.revision
          const state = capture()
          const kept = this.discarding
            ? this.unavailable?.filter((tab) => tab !== this.discarding)
            : this.unavailable
          if (kept?.length) state.unavailable = kept
          if (this.expanded) state.expanded = this.expanded
          if (this.search) state.search = this.search
          if (this.detached.size) state.detached = [...this.detached]
          await workspace.save(workspace.key, state)
          if (written === this.revision || !this.urgent) break
        }
        saved = true
        this.report()
        return true
      } catch (error) {
        this.report(errorText(error))
        return false
      } finally {
        this.pending = undefined
        this.urgent = false
        // A refusal waits for the next change or for Retry.
        if (saved && written !== this.revision) this.arm()
      }
    })
    return this.pending
  }
}
export const JournalContext = createContext<WorkspaceJournal | undefined>(
  undefined,
)
