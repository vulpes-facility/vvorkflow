import { createContext } from 'react'

/** The actions that the menu of a tab shows when they have a handler. */
export const TabActions = createContext<{
  /** Ends the session of a terminal tab, as the close of a terminal window does. */
  onKillTerminal?: (sessionId: string) => void
  /** Opens the diff of a file with its text in the commit `HEAD`. */
  openChanges?: (worktree: string, path: string) => void
  /** Opens the preview of a Markdown file. */
  openPreview?: (worktree: string, path: string) => void
}>({})
