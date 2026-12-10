import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import {
  createSession,
  isTauri,
  killSession,
  listProfiles,
  listSessions,
  readSettings,
  type TerminalSession,
} from '@/shared/api'
import { openEngineStream, sessionHub as hub } from './engine-stream'

/** The worktree where a new terminal starts, or none for the projects root. */
export type TerminalFolder = () => string | undefined

/**
 * The profile of a new terminal: the named one, or the profile of the
 * settings when the engine has it, or none for the default profile of the
 * engine (`docs/architecture.md`, "Terminal sessions", "Profiles").
 */
async function profileOf(named?: string): Promise<string | undefined> {
  if (named) return named
  const kept = (await readSettings()).terminalProfile
  if (!kept) return undefined
  const found = await listProfiles()
  return found.some((profile) => profile.name === kept) ? kept : undefined
}

/**
 * The terminal sessions of the engine: the sessions that run at start, each
 * session that the user starts, with the profile of the settings or a named
 * one, the kill of a session, and the names of the profiles of the engine.
 */
export function useEngineTerminals(folder: TerminalFolder) {
  const [terminals, setTerminals] = useState<TerminalSession[]>([])
  const available = isTauri()
  const profiles = useQuery({
    queryKey: ['terminal-profiles'],
    queryFn: async () => (await listProfiles()).map((profile) => profile.name),
    enabled: available,
  }).data
  useEffect(() => {
    if (!available) return
    let cancelled = false
    void openEngineStream()
      .then(() => listSessions())
      .then((list) => {
        if (!cancelled) setTerminals(list.map((info) => hub.session(info)))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [available])

  const newTerminalWith = useCallback(
    (named?: string) => {
      // The terminal takes the size of its tab when it opens.
      void profileOf(named)
        .then((profile) => createSession(80, 24, folder(), profile))
        .then((info) =>
          setTerminals((current) => [...current, hub.session(info)]),
        )
        .catch(() => {})
    },
    [folder],
  )
  const newTerminal = useCallback(() => newTerminalWith(), [newTerminalWith])
  const killTerminal = useCallback((session: string) => {
    void killSession(session).catch(() => {})
  }, [])
  return available
    ? { terminals, profiles, newTerminal, newTerminalWith, killTerminal }
    : {
        terminals,
        profiles: undefined,
        newTerminal: undefined,
        newTerminalWith: undefined,
        killTerminal: undefined,
      }
}
