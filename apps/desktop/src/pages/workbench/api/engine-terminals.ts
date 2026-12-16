import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TerminalStart } from '../model/harnesses'
import { parseTabs, terminalsOf } from '../model/workspace-tabs'
import {
  createSession,
  isTauri,
  killSession,
  listProfiles,
  listSessions,
  readSettings,
  terminalProfileFromSettings,
  writeSession,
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
  return terminalProfileFromSettings(...layers, app)
}

/** Whether `folder` is `project`, or in it. */
function inside(folder: string, project: string): boolean {
  return (
    folder === project ||
    folder.startsWith(project.endsWith('/') ? project : `${project}/`) ||
    folder.startsWith(project.endsWith('\\') ? project : `${project}\\`)
  )
}

// Replay only the events that arrived after the request started. A slow
// session.list must neither detach a new terminal nor revive a dead one.
export function useSessionList() {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const loading = useRef<Map<string, SessionInfo | null>>(undefined)
  const change = useCallback((id: string, info: SessionInfo | null) => {
    loading.current?.set(id, info)
    setSessions((previous) => {
      const rest = previous.filter((item) => item.id !== id)
      return info ? [...rest, info] : rest
    })
  }, [])
  const refresh = useCallback(async () => {
    const changes = new Map<string, SessionInfo | null>()
    loading.current = changes
    try {
      await openEngineStream()
      const listed = await listSessions()
      if (loading.current !== changes) return
      const live = new Map(listed.map((item) => [item.id, item]))
      for (const [id, info] of changes) {
        if (info) live.set(id, info)
        else live.delete(id)
      }
      setSessions([...live.values()])
    } finally {
      if (loading.current === changes) loading.current = undefined
    }
  }, [])
  useEffect(() => {
    if (!isTauri()) return
    void refresh().catch(() => {})
    return hub.onEnd((id) => change(id, null))
  }, [refresh, change])
  return { sessions, change, refresh }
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
  { sessions, change }: ReturnType<typeof useSessionList>,
) {
  const [problem, setProblem] = useState<string>()
  const [requestedTerminal, requestTerminal] = useState<string>()
  // The sessions that the user showed from Welcome, and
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
  const { terminals, otherTerminals } = useMemo(() => {
    const adoptedIds = adopted.key === key ? adopted.ids : new Set<string>()
    const named = new Set(terminalsOf(workspace?.state))
    const projects = workspace?.projects ?? []
    const from = workspace?.from ?? []
    const detached = new Set(parseTabs(workspace?.state)?.detached)
    const belongs = (info: SessionInfo) =>
      adoptedIds.has(info.id) ||
      (!detached.has(info.id) &&
        (named.has(info.id) ||
          (info.workspace
            ? info.workspace === key || from.includes(info.workspace)
            : projects.some((project) => inside(info.folder, project)))))
    return {
      terminals: sessions.filter(belongs).map((info) => hub.session(info)),
      otherTerminals: sessions
        .filter(
          (info) =>
            (!info.workspace || detached.has(info.id)) && !belongs(info),
        )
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
  const cache = useQueryClient()
  const newTerminalWith = useCallback(
    async (start?: TerminalStart) => {
      try {
        // A project setting cannot choose the shell that receives a command.
        // Plugin management stays outside the worktree. Harnesses run in it.
        const run = typeof start === 'object' ? start : undefined
        const install = run && !run.inWorkspace
        const cwd = install ? undefined : folder()
        const profile =
          typeof start === 'object'
            ? undefined
            : await profileOf(start, layerProfiles(cwd))
        const info = await createSession(80, 24, cwd, profile, key)
        change(info.id, info)
        requestTerminal(info.id)
        setProblem(undefined)
        if (!info.workspace) adopt(info.id)
        if (install) {
          const stop = hub.onEnd((id) => {
            if (id !== info.id) return
            stop()
            void cache.invalidateQueries({ queryKey: ['agent-home'] })
          })
        }
        if (run) await writeSession(info.id, run.command + '\r')
      } catch (error) {
        setProblem(String(error))
      }
    },
    [folder, key, adopt, layerProfiles, change, cache],
  )
  const newTerminal = useCallback(() => newTerminalWith(), [newTerminalWith])
  const killTerminal = useCallback(
    async (session: string) => {
      await killSession(session)
      hub.keepUntilEnd(session)
      change(session, null)
    },
    [change],
  )
  const showTerminal = useCallback(
    (session: TerminalSession) => {
      adopt(session.id)
      requestTerminal(session.id)
    },
    [adopt],
  )
  return available
    ? {
        terminals,
        otherTerminals,
        problem,
        showTerminal,
        requestedTerminal,
        profiles: profiles?.map((profile) => profile.name),
        defaultProfile: profiles?.find((profile) => profile.default)?.name,
        newTerminal,
        newTerminalWith,
        killTerminal,
      }
    : {
        terminals,
        otherTerminals,
        problem,
        showTerminal: undefined,
        profiles: undefined,
        defaultProfile: undefined,
        newTerminal: undefined,
        newTerminalWith: undefined,
        killTerminal: undefined,
      }
}
