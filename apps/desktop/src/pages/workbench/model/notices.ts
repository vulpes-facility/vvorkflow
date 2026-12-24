import { createContext } from 'react'

/**
 * A notice of the workbench, which the status bar shows
 * (`docs/conventions/design.md`, "Shell", item 8), with the actions that end
 * it.
 */
export interface Notice {
  message: string
  /** An error is an alert; information is a status (WCAG 2.2 SC 4.1.3). */
  tone?: 'error' | 'info'
  /**
   * The rule of the order: first a notice that can lose edits, then the
   * result of the last action, then the state of a file, the workspace or a
   * terminal.
   */
  level: 'edits' | 'action' | 'state'
  /** An action with a name, such as Use disk version. */
  action?: { label: string; run: (trigger: HTMLButtonElement) => void }
  retry?: () => void
  dismiss?: () => void
}

const levels: Notice['level'][] = ['edits', 'action', 'state']

/**
 * @returns The notice that the status bar shows: the first of the first
 *   level, in the order of the list.
 */
export function firstNotice(notices: readonly (Notice | undefined)[]) {
  for (const level of levels) {
    const notice = notices.find((each) => each?.level === level)
    if (notice) return notice
  }
}

const none: readonly Notice[] = []

/**
 * The notices of the panels of the editor area, by the id of the panel. The
 * status bar shows those of the active panel, and the tab of a panel shows
 * that it has one, so that a notice waits for the user on its tab.
 */
export class PanelNotices {
  private readonly notices = new Map<string, readonly Notice[]>()
  private readonly listeners = new Set<() => void>()

  /** Sets the notices of a panel; none removes them. */
  set(id: string, notices: readonly Notice[]) {
    if (notices.length) this.notices.set(id, notices)
    else if (!this.notices.delete(id)) return
    for (const listener of this.listeners) listener()
  }

  /** The same list until the next change, for `useSyncExternalStore`. */
  get(id: string | undefined): readonly Notice[] {
    return (id !== undefined && this.notices.get(id)) || none
  }

  /** For `useSyncExternalStore`. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

export const PanelNoticesContext = createContext(new PanelNotices())
