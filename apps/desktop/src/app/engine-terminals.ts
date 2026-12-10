import { useCallback, useEffect, useState } from 'react'
import {
  createSession,
  isTauri,
  killSession,
  listSessions,
  openStream,
  SessionHub,
  type TerminalSession,
} from '@/shared/api'

/** The worktree where a new terminal starts, or none for the projects root. */
export type TerminalFolder = () => string | undefined

/**
 * The terminal sessions of the engine: the sessions that run at start, each
 * session that the user starts, and the kill of a session.
 */
export function useEngineTerminals(folder: TerminalFolder) {
  const [hub] = useState(() => new SessionHub())
  const [terminals, setTerminals] = useState<TerminalSession[]>([])
  const available = isTauri()
  useEffect(() => {
    if (!available) return
    let cancelled = false
    void openStream((message) => hub.receive(message))
      .then(() => listSessions())
      .then((list) => {
        if (!cancelled) setTerminals(list.map((info) => hub.session(info)))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hub, available])

  const newTerminal = useCallback(() => {
    // The terminal takes the size of its tab when it opens.
    void createSession(80, 24, folder())
      .then((info) =>
        setTerminals((current) => [...current, hub.session(info)]),
      )
      .catch(() => {})
  }, [hub, folder])
  const killTerminal = useCallback((session: string) => {
    void killSession(session).catch(() => {})
  }, [])
  return available
    ? { terminals, newTerminal, killTerminal }
    : { terminals, newTerminal: undefined, killTerminal: undefined }
}
