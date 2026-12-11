import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { terminalsOf } from '../model/workspace-tabs'
import {
  createSession,
  isTauri,
  killSession,
  listProfiles,
  listSessions,
  readSettings,
  type SessionInfo,
  type TerminalSession,
} from '@/shared/api'
import { openEngineStream, sessionHub as hub } from './engine-stream'

/** The worktree where a new terminal starts, or none for the projects root. */
export type TerminalFolder = () => string | undefined

/** The current workspace, for its terminals. */
export interface TerminalWorkspace {
  key: string
  /** The absolute paths of its projects. */
  projects: string[]
  /** The state of its tabs that the engine kept. */
  state?: unknown
  /**
   * The keys of the workspaces that it continues, as a workspace of one
   * project that got a workspace file: their sessions belong to it too.
   */
  from?: string[]
}

/**
 * The profiles of the layers under the app for a new terminal in a folder,
 * in their order: the project of the folder, then the workspace.
 */
export type LayerProfiles = (folder: string | undefined) => (string | null)[]

/**
 * The profile of a new terminal: the named one, or the first profile of the
 * layers that the engine has, then that of the app settings, or none for
 * the default profile of the engine (`docs/architecture.md`, "Settings",
 * rule 7).
 */
async function profileOf(
  named: string | undefined,
  layers: (string | null)[],
): Promise<string | undefined> {
  if (named) return named
  const app = (await readSettings()).terminalProfile
  const wanted = [...layers, app].filter((name): name is string =>
    Boolean(name),
  )
  if (wanted.length === 0) return undefined
  const found = await listProfiles()
  return wanted.find((name) => found.some((profile) => profile.name === name))
}

/** Whether `folder` is `project`, or in it. */
function inside(folder: string, project: string): boolean {
  return (
    folder === project ||
    folder.startsWith(project.endsWith('/') ? project : `${project}/`) ||
    folder.startsWith(project.endsWith('\\') ? project : `${project}\\`)
  )
}

/**
 * The terminal sessions of the engine for the current workspace
 * (`docs/architecture.md`, "Workspaces", "Terminals of a workspace"): the
 * sessions with its key, those whose tabs its state keeps, and those with no
 * key whose folder is in one of its projects. The engine lists them again
 * each time the workspace changes.
 *
 * @returns The sessions of the workspace; the sessions of no workspace, for
 *   the Welcome tab; the action that shows one of them in the workspace; the
 *   start of a session in the workspace, with the profile of the layers of
 *   the settings or a named one; the kill of a session; the names of the profiles of the
 *   engine; and the name of the profile that the operating system names as
 *   the default.
 */
export function useEngineTerminals(
  folder: TerminalFolder,
  workspace: TerminalWorkspace | undefined,
  layerProfiles: LayerProfiles,
) {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  // The sessions of no workspace that the user showed in the workspace, and
  // the sessions that started in a window with no workspace.
  const [adopted, setAdopted] = useState<{
    key?: string
    ids: ReadonlySet<string>
  }>({ ids: new Set() })
  const available = isTauri()
  const key = workspace?.key
  const profiles = useQuery({
    queryKey: ['terminal-profiles'],
    queryFn: listProfiles,
    enabled: available,
  }).data
  useEffect(() => {
    if (!available) return
    let cancelled = false
    void openEngineStream()
      .then(() => listSessions())
      .then((list) => {
        if (!cancelled) setSessions(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [available, key])

  useEffect(
    () =>
      hub.onEnd((id) =>
        setSessions((current) => current.filter((info) => info.id !== id)),
      ),
    [],
  )

  const { terminals, otherTerminals } = useMemo(() => {
    const adoptedIds = adopted.key === key ? adopted.ids : new Set<string>()
    const named = new Set(terminalsOf(workspace?.state))
    const projects = workspace?.projects ?? []
    const from = workspace?.from ?? []
    const belongs = (info: SessionInfo) =>
      info.workspace
        ? info.workspace === key || from.includes(info.workspace)
        : adoptedIds.has(info.id) ||
          named.has(info.id) ||
          projects.some((project) => inside(info.folder, project))
    return {
      terminals: sessions.filter(belongs).map((info) => hub.session(info)),
      otherTerminals: sessions
        .filter((info) => !info.workspace && !belongs(info))
        .map((info) => hub.session(info)),
    }
  }, [sessions, workspace, key, adopted])

  const adopt = useCallback(
    (id: string) =>
      setAdopted((last) => ({
        key,
        ids: new Set([...(last.key === key ? last.ids : []), id]),
      })),
    [key],
  )
  const newTerminalWith = useCallback(
    (named?: string) => {
      // The terminal takes the size of its tab when it opens.
      const start = folder()
      void profileOf(named, layerProfiles(start))
        .then((profile) => createSession(80, 24, start, profile, key))
        .then((info) => {
          setSessions((current) => [...current, info])
          if (!info.workspace) adopt(info.id)
        })
        .catch(() => {})
    },
    [folder, key, adopt, layerProfiles],
  )
  const newTerminal = useCallback(() => newTerminalWith(), [newTerminalWith])
  const killTerminal = useCallback((session: string) => {
    void killSession(session).catch(() => {})
  }, [])
  const showTerminal = useCallback(
    (session: TerminalSession) => adopt(session.id),
    [adopt],
  )
  return available
    ? {
        terminals,
        otherTerminals,
        showTerminal,
        profiles: profiles?.map((profile) => profile.name),
        defaultProfile: profiles?.find((profile) => profile.default)?.name,
        newTerminal,
        newTerminalWith,
        killTerminal,
      }
    : {
        terminals,
        otherTerminals,
        showTerminal: undefined,
        profiles: undefined,
        defaultProfile: undefined,
        newTerminal: undefined,
        newTerminalWith: undefined,
        killTerminal: undefined,
      }
}
