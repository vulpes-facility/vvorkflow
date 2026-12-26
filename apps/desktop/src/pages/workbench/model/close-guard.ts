import type { IDockviewPanel } from 'dockview-react'
import { createContext } from 'react'

/** A panel with unsaved edits. */
export interface UnsavedPanel {
  title: string
  /**
   * The key of the document of the panel (`documentKey`). The panels of one
   * document show one text: their close asks one question and saves once,
   * and asks nothing while another panel of the document stays open.
   */
  documentKey?: string
  /**
   * Whether no workspace backup keeps the edits, as for a file outside the
   * worktrees: a switch of the workspace or a close of the window asks
   * about them also when the backup keeps the others.
   */
  unkept?: boolean
  /**
   * Saves the edits. `closing` is true for the answer Save of a question
   * before a close, after which the panel closes.
   *
   * @returns Whether the disk has them, so that the panel can close.
   */
  save: (closing?: boolean) => Promise<boolean>
}

/** The question before a close of panels with unsaved edits or terminals. */
export interface CloseRequest {
  /** The titles of the panels with unsaved edits. */
  titles: string[]
  /** The titles of the terminal panels, whose terminals end with the close. */
  terminals: string[]
  /**
   * Saves each of them, and closes the panels whose edits are on the disk.
   * It never rejects: a save that fails keeps its panel open.
   */
  save: () => Promise<void>
  /** Closes the panels, and drops the edits. */
  discard: () => void
  /** Keeps the panels open, with their edits. */
  cancel: () => void
}

/** The session of a terminal panel. */
function sessionOf(panel: IDockviewPanel): string | undefined {
  const params = panel.params as
    { kind?: string; sessionId?: string } | undefined
  return params?.kind === 'terminal' ? params.sessionId : undefined
}

/**
 * The panels of the editor area with unsaved edits, and the terminal panels.
 * Each way to close a panel goes through {@link CloseGuard.close}, because
 * dockview closes a panel with no question: a panel with unsaved edits closes
 * only after the user saves them or drops them, and the close of a terminal
 * panel ends its terminal after the user agrees. The guard asks one question
 * at a time, and each question gets one answer: a new question cancels the
 * open one, and only the first answer to the open question acts.
 */
export class CloseGuard {
  private readonly released = new WeakSet<IDockviewPanel>()
  private readonly unsaved = new Map<string, UnsavedPanel>()
  private readonly listeners = new Set<() => void>()
  /** Shows the question to the user. */
  private readonly ask: (request: CloseRequest) => void
  /** Ends the terminal of a session. */
  private end: (sessionId: string) => void | Promise<void> = () => {}
  private checkpoint?: () => Promise<boolean>
  private failed: (error: unknown) => void = () => {}
  /** Keeps a panel that the user closes, for Reopen closed tab. */
  private closed?: (panel: IDockviewPanel) => void
  /** The question that waits for its answer. */
  private open?: CloseRequest

  constructor(ask: (request: CloseRequest) => void) {
    this.ask = ask
  }

  configure(
    checkpoint: (() => Promise<boolean>) | undefined,
    failed: (error: unknown) => void,
  ) {
    this.checkpoint = checkpoint
    this.failed = failed
  }
  /**
   * Sets what keeps each panel that the user closes, just before it goes:
   * only a close through {@link CloseGuard.close}, never a release.
   */
  recordClosesWith(record: ((panel: IDockviewPanel) => void) | undefined) {
    this.closed = record
  }

  /** Sets how the close of a terminal panel ends its terminal. */
  endTerminalsWith(
    end: ((sessionId: string) => void | Promise<void>) | undefined,
  ) {
    this.end = end ?? (() => {})
  }

  /** Marks a panel as unsaved, or as saved with no panel. */
  mark(id: string, panel: UnsavedPanel | undefined) {
    if (panel) this.unsaved.set(id, panel)
    else if (!this.unsaved.delete(id)) return
    for (const listener of this.listeners) listener()
  }

  has(id: string): boolean {
    return this.unsaved.has(id)
  }

  /** Whether a panel of the document of `key` has unsaved edits. */
  hasDocument(key: string): boolean {
    return [...this.unsaved.values()].some((panel) => panel.documentKey === key)
  }

  /**
   * The unsaved panels of `ids` by their document, for a question: one entry
   * for the panels of one document, with the panel that saves their edits.
   * A panel of a document that a panel outside `ids` shows is in no entry,
   * because that panel keeps the edits open.
   */
  private byDocument(ids: readonly string[]) {
    const asked = new Set(ids)
    const documents = new Map<string | symbol, { id: string; ids: string[] }>()
    for (const id of ids) {
      const key = this.unsaved.get(id)?.documentKey
      if (
        key !== undefined &&
        [...this.unsaved].some(
          ([other, panel]) => panel.documentKey === key && !asked.has(other),
        )
      )
        continue
      const group = key ?? Symbol(id)
      const entry = documents.get(group)
      if (entry) entry.ids.push(id)
      else documents.set(group, { id, ids: [id] })
    }
    return [...documents.values()]
  }

  /**
   * Saves the edits of a panel.
   *
   * @returns Whether the disk has them: true also for a panel with no
   *   unsaved edits.
   */
  save(id: string, closing = false): Promise<boolean> {
    return this.unsaved.get(id)?.save(closing) ?? Promise.resolve(true)
  }

  /**
   * Saves the edits of a panel for the answer Save: a panel whose edits
   * reached the disk since the question counts as saved, and a save that
   * throws did not go through, with its error as a notice.
   */
  private saveForAnswer(id: string): Promise<boolean> {
    return Promise.resolve()
      .then(() => this.save(id, true))
      .catch((error: unknown) => {
        this.failed(error)
        return false
      })
  }

  /**
   * Asks `request`, after the open question gets the answer Cancel. An
   * answer takes the question: the first one acts, and a later answer, or an
   * answer to a question that a new one replaced, does nothing.
   */
  private question(request: CloseRequest) {
    this.open?.cancel()
    const take = () => {
      if (this.open !== asked) return false
      this.open = undefined
      return true
    }
    const asked: CloseRequest = {
      ...request,
      save: () => (take() ? request.save() : Promise.resolve()),
      discard: () => {
        if (take()) request.discard()
      },
      cancel: () => {
        if (take()) request.cancel()
      },
    }
    this.open = asked
    this.ask(asked)
  }

  /** For `useSyncExternalStore`. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A lifecycle transition removes only the view. It never ends a shell
   * or treats a workspace switch as consent to discard changes. */
  release(
    panel: IDockviewPanel | undefined,
    reason:
      | 'session-ended'
      | 'workspace-saved'
      | 'project-removed'
      | 'preview-hidden'
      | 'preview-replaced'
      | 'entry-moved'
      | 'untitled-saved',
  ) {
    if (!panel || this.released.has(panel)) return
    const kind = panel.params?.kind
    if (reason === 'session-ended' && kind !== 'terminal') return
    if (reason === 'preview-hidden' && kind !== 'preview') return
    // A tab that the next preview replaces, or that a move replaces, never
    // drops edits.
    if (
      (reason === 'preview-replaced' || reason === 'entry-moved') &&
      this.unsaved.has(panel.id)
    )
      return
    if (kind === 'settings' || kind === 'welcome' || kind === 'pager') return
    this.remove(panel)
  }

  private remove(panel: IDockviewPanel, closed = false) {
    if (this.released.has(panel)) return
    if (closed) this.closed?.(panel)
    this.released.add(panel)
    this.mark(panel.id, undefined)
    panel.api.close()
  }

  /**
   * Closes the panels, after the question when some have unsaved edits or
   * terminals. The close of a terminal panel ends its terminal.
   */
  close(panels: IDockviewPanel[]) {
    const closeAll = (list: IDockviewPanel[]) => {
      for (const panel of list) {
        if (this.released.has(panel)) continue
        const session = sessionOf(panel)
        const ending = session === undefined ? undefined : this.end(session)
        if (ending)
          void ending.then(() => this.remove(panel, true)).catch(this.failed)
        else this.remove(panel, true)
      }
    }
    const documents = this.byDocument(
      panels.filter((panel) => this.unsaved.has(panel.id)).map(({ id }) => id),
    )
    const terminals = panels.filter((panel) => sessionOf(panel) !== undefined)
    if (documents.length === 0 && terminals.length === 0) {
      closeAll(panels)
      return
    }
    this.question({
      titles: documents.map(({ id }) => this.unsaved.get(id)!.title),
      terminals: terminals.map((panel) => panel.title ?? 'Terminal'),
      save: async () => {
        const saved = await Promise.all(
          documents.map(({ id }) => this.saveForAnswer(id)),
        )
        // The panels of a document whose save did not go through stay open,
        // with their edits.
        const kept = new Set(
          documents.flatMap(({ ids }, index) => (saved[index] ? [] : ids)),
        )
        closeAll(panels.filter((panel) => !kept.has(panel.id)))
      },
      discard: () => closeAll(panels),
      cancel: () => {},
    })
  }

  /**
   * Asks about each panel with unsaved edits before the window closes. With
   * a backup of the workspace, it asks only about the edits that no backup
   * keeps, and then writes the backup.
   *
   * @returns Whether the window can close: true when no panel has unsaved
   *   edits, or when the user saved them all or dropped them; false when the
   *   user keeps the window, or a save did not go through.
   */
  async confirmAll(): Promise<boolean> {
    if (!this.checkpoint) return this.confirmEdits()
    const unkept = new Set(
      [...this.unsaved].flatMap(([id, panel]) => (panel.unkept ? [id] : [])),
    )
    if (unkept.size > 0 && !(await this.confirmEdits(unkept))) return false
    return this.checkpoint()
  }

  confirmEdits(ids?: ReadonlySet<string>): Promise<boolean> {
    const documents = this.byDocument(
      [...this.unsaved.keys()].filter((id) => !ids || ids.has(id)),
    )
    if (documents.length === 0) return Promise.resolve(true)
    return new Promise((resolve) => {
      this.question({
        titles: documents.map(({ id }) => this.unsaved.get(id)!.title),
        terminals: [],
        save: async () => {
          const saved = await Promise.all(
            documents.map(({ id }) => this.saveForAnswer(id)),
          )
          resolve(saved.every(Boolean))
        },
        discard: () => resolve(true),
        cancel: () => resolve(false),
      })
    })
  }
}

/** The guard of the editor area of the workbench. */
export const CloseGuardContext = createContext(
  new CloseGuard((request) => request.cancel()),
)
