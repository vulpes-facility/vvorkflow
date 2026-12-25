import type { EditorSnapshot, TabParams, WorkspaceTab } from './workspace-tabs'
import { tabOf } from './workspace-tabs'

/** The most closed tabs that the history keeps. */
const LIMIT = 20

/** A tab that the user closed, and its place. */
export interface ClosedTab {
  tab: WorkspaceTab
  /** The index of its group, in the order of the groups. */
  group: number
  /** Its index in the tab strip of its group. */
  index: number
}

/**
 * The entry of a tab that the user closes, or none for a tab that does not
 * come back: a terminal, whose terminal ended, an untitled tab, whose text
 * the user saved or dropped, and the Welcome and Settings tabs. The entry keeps the place in the file and the scroll, and drops the
 * unsaved text, which the user saved or dropped at the close. A preview tab
 * comes back as a normal tab.
 */
export function closedTab(
  params: TabParams | undefined,
  editor: EditorSnapshot | undefined,
  group: number,
  index: number,
): ClosedTab | undefined {
  const state = editor ?? params?.editor
  const place = state && {
    anchor: state.anchor,
    head: state.head,
    top: state.top,
    left: state.left,
  }
  const tab = tabOf(params && { ...params, editor: place, preview: undefined })
  if (!tab || tab.kind === 'terminal' || tab.kind === 'untitled')
    return undefined
  return { tab, group, index }
}

/**
 * The tabs that the user closed in the workspace of the window, the last one
 * first (docs/architecture/workbench.md, "Tabs"): Reopen closed tab takes
 * them back. A switch to another workspace starts a new history.
 */
export class ClosedTabHistory {
  private entries: ClosedTab[] = []
  private key?: string
  private readonly listeners = new Set<() => void>()

  /** Starts the history of the workspace `key`, when it is new. */
  use(key: string | undefined) {
    if (key === this.key) return
    this.key = key
    this.set([])
  }

  push(entry: ClosedTab) {
    this.set([...this.entries, entry].slice(-LIMIT))
  }

  /**
   * Takes the last closed tab that `valid` accepts, such as a tab of an open
   * worktree, and drops each later one that it does not accept.
   */
  pop(valid: (entry: ClosedTab) => boolean): ClosedTab | undefined {
    const entries = [...this.entries]
    let found: ClosedTab | undefined
    while (!found && entries.length) {
      const entry = entries.pop()!
      if (valid(entry)) found = entry
    }
    this.set(entries)
    return found
  }

  /**
   * Gives the closed tabs of a moved file or folder of `worktree` its new
   * path, as a rename in the Explorer does to the open tabs.
   */
  move(worktree: string, from: string, to: string) {
    this.set(
      this.entries.map((entry) => {
        const { tab } = entry
        if (
          !('path' in tab) ||
          tab.worktree !== worktree ||
          !(tab.path === from || tab.path.startsWith(from + '/'))
        )
          return entry
        return {
          ...entry,
          tab: { ...tab, path: to + tab.path.slice(from.length) },
        }
      }),
    )
  }

  /** The number of closed tabs, for `useSyncExternalStore`. */
  size = () => this.entries.length

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(entries: ClosedTab[]) {
    this.entries = entries
    for (const listener of this.listeners) listener()
  }
}
