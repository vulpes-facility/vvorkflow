import type { Navigation } from './navigation'
import type { Text } from '@codemirror/state'
import { createContext } from 'react'
import type { TabParams } from './workspace-tabs'

export const isMarkdown = (path: string) =>
  /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path)

/**
 * The text of the open Markdown files, as their editors show it, for their
 * previews: the immutable document, with no copy of the text at each key.
 * The editors of one file show one text, so the document stays while one of
 * them is open.
 */
export class LiveDocuments {
  private docs = new Map<string, { doc: Text; editors: number }>()
  private listeners = new Set<() => void>()
  read(key: string) {
    return this.docs.get(key)?.doc
  }
  /**
   * Adds an editor of the document of `key`, with its text.
   *
   * @returns The removal of the editor.
   */
  hold(key: string, doc: Text): () => void {
    const held = this.docs.get(key)
    this.docs.set(key, { doc, editors: (held?.editors ?? 0) + 1 })
    this.changed()
    let open = true
    return () => {
      const entry = this.docs.get(key)
      if (!open || !entry) return
      open = false
      if (--entry.editors <= 0) this.docs.delete(key)
      this.changed()
    }
  }
  /** Takes a new text of an open document. */
  publish(key: string, doc: Text) {
    const entry = this.docs.get(key)
    if (!entry || entry.doc === doc) return
    entry.doc = doc
    this.changed()
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private changed() {
    for (const listener of this.listeners) listener()
  }
}

/** The actions that the menu of a tab shows when they have a handler. */
export const TabActions = createContext<{
  /** Opens the diff of a file with its text in the commit `HEAD`. */
  review?: (tree: string, path: string, comparison: string) => void
  openChanges?: (worktree: string, path: string) => void
  /** Opens the preview of a Markdown file. */
  openPreview?: (worktree: string, path: string, split?: boolean) => void
  navigation?: Navigation
  documents?: LiveDocuments
  /** Copies the path of a file, or its path in its worktree (`relative`). */
  copyPath?: (
    worktree: string | undefined,
    path: string,
    relative: boolean,
  ) => void
  /** Shows a file of a worktree in the Explorer. */
  revealInExplorer?: (worktree: string, path: string) => void
  /** Shows a file of a worktree in the file manager of the system. */
  revealInOs?: (worktree: string, path: string) => void
}>({})

/**
 * The file of a tab of a file, its diff, its preview or its review, for the
 * actions on its path: a user instruction has no worktree.
 */
export function tabFile(
  params: TabParams | undefined,
): { worktree: string | undefined; path: string } | undefined {
  const { kind, worktree, path } = params ?? {}
  return (kind === 'file' ||
    kind === 'diff' ||
    kind === 'preview' ||
    kind === 'review') &&
    path
    ? { worktree, path }
    : undefined
}
