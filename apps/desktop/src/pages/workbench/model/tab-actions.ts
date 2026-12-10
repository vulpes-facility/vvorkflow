import { createContext } from 'react'

/** The actions that the menu of a tab shows when they have a handler. */
export const TabActions = createContext<{
  /** Ends the session of a terminal tab, as the close of a terminal window does. */
  onKillTerminal?: (sessionId: string) => void
}>({})
