import type { IDockviewPanel } from 'dockview-react'
import { createContext } from 'react'

/** A panel with unsaved edits. */
export interface UnsavedPanel {
  title: string
  /**
   * Saves the edits.
   *
   * @returns Whether the disk has them, so that the panel can close.
   */
  save: () => Promise<boolean>
}

/** The question before a close of panels with unsaved edits. */
export interface CloseRequest {
  /** The titles of the panels with unsaved edits. */
  titles: string[]
  /** Saves each of them, and closes the panels whose edits are on the disk. */
  save: () => Promise<void>
  /** Closes the panels, and drops the edits. */
  discard: () => void
  /** Keeps the panels open, with their edits. */
  cancel: () => void
}

/**
 * The panels of the editor area with unsaved edits. Each way to close a panel
 * goes through {@link CloseGuard.close}, because dockview closes a panel
 * with no question: a panel with unsaved edits closes only after the user
 * saves them or drops them.
 */
export class CloseGuard {
  private readonly unsaved = new Map<string, UnsavedPanel>()
  private readonly listeners = new Set<() => void>()
  /** Shows the question to the user. */
  private readonly ask: (request: CloseRequest) => void

  constructor(ask: (request: CloseRequest) => void) {
    this.ask = ask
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

  /** For `useSyncExternalStore`. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Closes the panels, after the question when some have unsaved edits. */
  close(panels: IDockviewPanel[]) {
    const closeAll = (list: IDockviewPanel[]) => {
      for (const panel of list) {
        this.unsaved.delete(panel.id)
        panel.api.close()
      }
      for (const listener of this.listeners) listener()
    }
    const unsaved = panels.filter((panel) => this.unsaved.has(panel.id))
    if (unsaved.length === 0) {
      closeAll(panels)
      return
    }
    this.ask({
      titles: unsaved.map((panel) => this.unsaved.get(panel.id)!.title),
      save: async () => {
        const saved = await Promise.all(
          unsaved.map((panel) => this.unsaved.get(panel.id)!.save()),
        )
        // A panel whose save did not go through stays open, with its edits.
        closeAll(
          panels.filter((panel) => {
            const index = unsaved.indexOf(panel)
            return index < 0 || saved[index]
          }),
        )
      },
      discard: () => closeAll(panels),
      cancel: () => {},
    })
  }

  /**
   * Asks about each panel with unsaved edits before the window closes.
   *
   * @returns Whether the window can close: true when no panel has unsaved
   *   edits, or when the user saved them all or dropped them; false when the
   *   user keeps the window, or a save did not go through.
   */
  confirmAll(): Promise<boolean> {
    const unsaved = [...this.unsaved.values()]
    if (unsaved.length === 0) return Promise.resolve(true)
    return new Promise((resolve) => {
      this.ask({
        titles: unsaved.map((panel) => panel.title),
        save: async () => {
          const saved = await Promise.all(unsaved.map((panel) => panel.save()))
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
  new CloseGuard((request) => request.discard()),
)
