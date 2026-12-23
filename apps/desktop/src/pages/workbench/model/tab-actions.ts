import type { Navigation } from './navigation'
import type { Text } from '@codemirror/state'
import { createContext } from 'react'
import type { TabParams } from './workspace-tabs'

export const isMarkdown = (path: string) =>
  /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path)

/** Share the immutable editor document without copying text on every key. */
export class LiveDocuments {
  private docs = new Map<string, Text>()
  private listeners = new Set<() => void>()
  read(id: string) {
    return this.docs.get(id)
  }
  publish(id: string, doc?: Text) {
    if (doc) this.docs.set(id, doc)
    else this.docs.delete(id)
    for (const listener of this.listeners) listener()
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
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
