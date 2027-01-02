import { createContext } from 'react'
import { createEmitter } from '@/shared/lib'

export type NoticeSource =
  'Agent' | 'Engine' | 'Files' | 'Git' | 'Terminal' | 'Window' | 'Workspace'

/** Only text and its origin survive the action or panel that produced it. */
export interface NoticeText {
  source: NoticeSource
  message: string
  /** A long result stays in the history as plain lines, never actions. */
  details?: readonly string[]
  /** An error is an alert. Information is a status (WCAG 2.2 SC 4.1.3). */
  tone?: 'error' | 'info'
}

/**
 * A notice of the workbench, which the status bar shows
 * (`docs/conventions/design.md`, "Shell", item 8), with the actions that end
 * it.
 */
export interface Notice extends NoticeText {
  /** Progress may change more often than a screen reader should announce. */
  announcement?: string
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
  /**
   * Work that runs, such as a switch of the workspace: its icon is an
   * indeterminate progress mark.
   */
  busy?: boolean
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

/** The state of the connection of the window, which the status bar tells. */
export interface ConnectionState {
  /**
   * The window restores its connection to the engine, after a probe that
   * did not reach it.
   */
  reconnecting?: boolean
  /**
   * The refusal of the connection that ended the probes of the window, such
   * as by an engine of another protocol, with the action that probes again.
   */
  refused?: { message: string; retry: () => void }
  baseProblem?: string
  terminalProblem?: string
  /** A problem with the workspace file; `info` is a notice, not an error. */
  syncProblem?: {
    message: string
    tone?: 'error' | 'info'
    retry?: () => void
    dismiss?: () => void
  }
}

/**
 * The state notices of the window, in their order in the status bar: the
 * connection to the engine, then `offline`, an engine of the Workspaces view
 * that does not answer, then `paired`, a problem of the paired devices, then
 * the workspace file and the terminals.
 */
export function stateNotices(
  connection: ConnectionState,
  offline?: Notice,
  paired?: Notice,
): Notice[] {
  const states: Notice[] = []
  if (connection.baseProblem)
    states.push({
      source: 'Engine',
      message: connection.baseProblem,
      level: 'state',
    })
  if (connection.reconnecting)
    states.push({
      source: 'Engine',
      message: 'Reconnecting…',
      tone: 'info',
      level: 'state',
    })
  // A refused connection gets no more probes: the notice tells why, and
  // Retry probes again.
  if (connection.refused)
    states.push({
      source: 'Engine',
      message: connection.refused.message,
      level: 'state',
      retry: connection.refused.retry,
    })
  if (offline) states.push(offline)
  if (paired) states.push(paired)
  if (connection.syncProblem)
    states.push({
      source: 'Workspace',
      ...connection.syncProblem,
      level: 'state',
    })
  if (connection.terminalProblem)
    states.push({
      source: 'Terminal',
      message: connection.terminalProblem,
      level: 'state',
    })
  return states
}

const none: readonly Notice[] = []

export interface NoticeEntry extends NoticeText {
  id: number
  time: number
}

function sameNotice(a: NoticeText, b: NoticeText) {
  return a.source === b.source && a.message === b.message && a.tone === b.tone
}

/** One window's most recent notices. Never retain action closures or panel references. */
export class NoticeHistory {
  private id = 0
  private entries: readonly NoticeEntry[] = []
  // Two tabs can report the same text. Link each live notice to its own
  // entry without keeping the notice or its tab alive.
  private readonly ids = new WeakMap<NoticeText, number>()
  private readonly changed = createEmitter()

  read = () => this.entries

  subscribe = this.changed.subscribe

  private record(notice: NoticeText) {
    const { source, message, tone, details } = notice
    const entry = {
      source,
      message,
      tone,
      ...(details?.length && { details }),
      id: ++this.id,
      time: Date.now(),
    }
    this.ids.set(notice, entry.id)
    this.entries = [entry, ...this.entries.slice(0, 99)]
    this.changed.emit()
    return entry
  }

  add<const T extends NoticeText>(notice: T): T {
    this.record(notice)
    return notice
  }

  // Keep the IDs of live notices across removals. A redraw still refers to
  // the same occurrence, and only a new occurrence gets a new unseen ID.
  remove(id: number) {
    const kept = this.entries.filter((entry) => entry.id !== id)
    if (kept.length === this.entries.length) return
    this.entries = kept
    this.changed.emit()
  }

  clear() {
    if (!this.entries.length) return
    this.entries = []
    this.changed.emit()
  }

  /** A new action can repeat an error. A rerender of a persistent state cannot. */
  changes(previous: readonly NoticeText[], next: readonly NoticeText[]) {
    for (const notice of next) {
      const prior = previous.find((item) => sameNotice(item, notice))
      const id = prior && this.ids.get(prior)
      if (id !== undefined) this.ids.set(notice, id)
      else this.record(notice)
    }
  }

  /** Open a live notice even after removal or 100 newer entries. */
  current(notice: NoticeText) {
    const id = this.ids.get(notice)
    return this.entries.find((item) => item.id === id) ?? this.record(notice)
  }
}

/**
 * The notices of the panels of the editor area, by the id of the panel. The
 * status bar shows those of the active panel, and the tab of a panel shows
 * that it has one, so that a notice waits for the user on its tab.
 */
export class PanelNotices {
  private readonly notices = new Map<string, readonly Notice[]>()
  private readonly changed = createEmitter()

  readonly history?: NoticeHistory

  constructor(history?: NoticeHistory) {
    this.history = history
  }

  /** Sets the notices of a panel; none removes them. */
  set(id: string, notices: readonly Notice[], record = true) {
    // Progress reports update in place without filling the history.
    if (record) this.history?.changes(this.get(id), notices)
    if (notices.length) this.notices.set(id, notices)
    else if (!this.notices.delete(id)) return
    this.changed.emit()
  }

  /** The same list until the next change, for `useSyncExternalStore`. */
  get(id: string | undefined): readonly Notice[] {
    return (id !== undefined && this.notices.get(id)) || none
  }

  /** For `useSyncExternalStore`. */
  subscribe = this.changed.subscribe
}

export const PanelNoticesContext = createContext(new PanelNotices())
