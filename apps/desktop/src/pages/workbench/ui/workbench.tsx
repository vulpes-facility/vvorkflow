import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  enginesQuery,
  listEngines,
  setWindowTitle,
  type WindowControls,
} from '@/shared/api'
import { engineId, errorText, type Platform } from '@/shared/lib'
import { projectQuery, useEngineExplorer } from '../api/engine-explorer'
import { useEngineProjects } from '../api/engine-projects'
import { recovery } from '../api/engine-stream'
import { nativePorts } from '../api/ports'
import { terminalWorktree } from '../model/terminal-owner'
import { canOrderProjects, projectsOf } from '../model/explorer-layout'
import { WorkspaceJournal } from '../model/workspace-journal'
import { useEngineTerminals, useSessionList } from '../api/engine-terminals'
import { useEngineWorkspace } from '../api/engine-workspace'
import { useEngineWorkspaces } from '../api/engine-workspaces'
import { choiceId } from '../model/workspace-list'
import { displayPath } from '../model/display-path'
import { useExternalTerminals } from '../api/external-terminals'
import { useSettingsLayers } from '../api/settings-layers'
import type { WorkspaceView } from '../model/workspace-tabs'
import type {
  AgentPort,
  AppPort,
  ConnectionPort,
  EnginePort,
  FilePort,
  SettingsPort,
  TerminalPort,
  WorkspacePort,
} from './ports'
import type { WindowContext } from './title-bar/title-bar'
import { WorkbenchPage } from './workbench-page'

interface WorkbenchProps {
  baseProblem?: string
  platform: Platform
  /** The native window, or none in a browser. */
  windowControls?: WindowControls
}

/** The workbench page on the engine and the app core. */
export function Workbench({
  platform,
  windowControls,
  baseProblem,
}: WorkbenchProps) {
  const [journal] = useState(() => new WorkspaceJournal())
  // The app core and the system, which a browser does not have.
  const [native] = useState(() => nativePorts(platform))
  // The active engine of the window, which supplies its workspace.
  const engine = engineId(
    useQuery({ ...enginesQuery(listEngines), enabled: native !== undefined })
      .data?.current,
  )
  const list = useSessionList()
  const reconnecting = useSyncExternalStore(
    recovery.subscribe,
    recovery.reconnecting,
  )
  const refusal = useSyncExternalStore(recovery.subscribe, recovery.refusal)
  const connectionRefused = useMemo(
    () =>
      refusal === undefined
        ? undefined
        : { message: errorText(refusal), retry: recovery.retry },
    [refusal],
  )
  const workspaces = useEngineWorkspace(journal, list.refresh)
  const workspaceList = useEngineWorkspaces(
    workspaces.openFolderPath,
    list.sessions,
    workspaces.runSwitch,
    workspaces.workspace?.file ? undefined : workspaces.workspace?.key,
  )
  const recentWorkspaces = useMemo(
    () =>
      workspaceList?.groups.flatMap((group) =>
        group.entries.map((entry) => ({
          id: choiceId(group, entry),
          name: entry.name,
          detail: displayPath(entry.path),
          file: entry.file,
        })),
      ) ?? [],
    [workspaceList],
  )
  const current = workspaces.workspace
  // The window gets the actions of agents in the workspace that it shows.
  const key = current?.key
  useEffect(() => native?.watchAgents(key), [native, key])
  const { repositories, errors, explorer } = useEngineExplorer(
    engine,
    current?.projects ?? [],
  )
  const { openError } = workspaces
  const projectErrors = useMemo(
    () => (openError ? [openError, ...errors] : errors),
    [openError, errors],
  )
  const {
    projects,
    engineError,
    engineVersion,
    engineRelease,
    engineProtocol,
    enginePermissions,
    createProject,
  } = useEngineProjects(engine)
  const { openPath, saveState, continues } = workspaces
  const workspace: WorkspaceView | undefined = useMemo(
    () =>
      current && {
        key: current.key,
        missingFolder: !current.file && current.projects.length === 0,
        state: current.state,
        continues,
        save: saveState,
      },
    [current, continues, saveState],
  )
  const { layers, profilesFor } = useSettingsLayers(
    engine,
    current,
    repositories,
    workspaces.writeSettings,
  )
  const from = workspaces.from
  const terminalWorkspace = useMemo(
    () => current && { ...current, from },
    [current, from],
  )
  // A terminal of a workspace starts in one of its worktrees, also while its
  // projects still open; a window with no workspace starts it in the root.
  const queryClient = useQueryClient()
  const projectsOfWorkspace = current?.projects
  const terminalFolder = useCallback(
    async (viewed?: string) => {
      if (!projectsOfWorkspace?.length) return undefined
      const opened = await Promise.all(
        projectsOfWorkspace.map((project) =>
          queryClient
            .fetchQuery({
              ...projectQuery(engine, project),
              staleTime: Infinity,
            })
            .catch(() => undefined),
        ),
      )
      const worktree = terminalWorktree(opened, viewed)
      if (!worktree) throw new Error('No project of this workspace is open.')
      return worktree
    },
    [projectsOfWorkspace, queryClient, engine],
  )
  const {
    terminals,
    otherTerminals,
    showTerminal,
    requestedTerminal,
    profiles,
    defaultProfile,
    newTerminal,
    newTerminalWith,
    killTerminal,
    problem,
  } = useEngineTerminals(
    engine,
    terminalFolder,
    terminalWorkspace,
    profilesFor,
    list,
    workspaces.hold,
  )
  const externalTerminals = useExternalTerminals(terminalFolder)
  // Each window shows the name of its workspace, also in the taskbar and the
  // window switcher of the system.
  const name = current?.name
  useEffect(
    () => setWindowTitle(name ? `${name} - vvorkflow` : 'vvorkflow'),
    [name],
  )
  const branch =
    current?.projects.length === 1
      ? repositories[0]?.worktrees.find((worktree) => worktree.current)?.branch
      : undefined
  const context: WindowContext | undefined = useMemo(
    () => (name ? { project: name, branch: branch ?? undefined } : undefined),
    [name, branch],
  )

  const app = useMemo(
    (): AppPort => ({ platform, windowControls, context, ...native?.app }),
    [platform, windowControls, context, native],
  )
  const connection = useMemo(
    (): ConnectionPort => ({
      reconnecting,
      refused: connectionRefused,
      baseProblem,
      switching: workspaces.switching,
      syncProblem: workspaces.syncProblem,
      terminalProblem: problem,
    }),
    [
      reconnecting,
      connectionRefused,
      baseProblem,
      workspaces.switching,
      workspaces.syncProblem,
      problem,
    ],
  )
  const engines = useMemo(
    (): EnginePort => ({
      ...native?.engines,
      error: engineError,
      version: engineVersion,
      release: engineRelease,
      protocol: engineProtocol,
      permissions: enginePermissions,
    }),
    [
      native,
      engineError,
      engineVersion,
      engineRelease,
      engineProtocol,
      enginePermissions,
    ],
  )
  const {
    removeProject,
    moveProject,
    openWorkspace,
    addProject,
    addFolder,
    openFolder,
  } = workspaces
  const orderProjects =
    canOrderProjects(current, repositories, enginePermissions) && !errors.length
      ? moveProject
      : undefined
  const workspacePort = useMemo(
    (): WorkspacePort => ({
      journal,
      projects,
      current: workspace,
      recent: recentWorkspaces,
      list: workspaceList,
      errors: projectErrors,
      openWorkspace,
      addProject,
      addFolder,
      openPath: native && openPath,
      moveProject:
        orderProjects &&
        (async (move) => {
          const source = repositories.find((repo) => repo.project === move.path)
          if (
            source &&
            repositories.some((repo) => repo.project === move.target)
          )
            await orderProjects(move, projectsOf(source))
        }),
      removeProject:
        removeProject &&
        ((repository, detached) =>
          repository.project
            ? removeProject(repository.project, detached)
            : undefined),
      openProject: (project) => openPath(project.id),
      createProject:
        createProject &&
        (async (name, signal) => {
          const project = await createProject(name)
          if (!signal.aborted) openPath(project.path)
        }),
      openFolder,
    }),
    [
      journal,
      projects,
      workspace,
      recentWorkspaces,
      workspaceList,
      projectErrors,
      openWorkspace,
      addProject,
      addFolder,
      openFolder,
      removeProject,
      orderProjects,
      repositories,
      native,
      openPath,
      createProject,
    ],
  )
  const files = useMemo(
    (): FilePort => ({ ...native?.files, explorer, repositories }),
    [native, explorer, repositories],
  )
  const { starting } = workspaces
  const terminalPort = useMemo(
    (): TerminalPort => ({
      sessions: terminals,
      requested: requestedTerminal,
      others: otherTerminals,
      show: showTerminal,
      profiles,
      defaultProfile,
      open: starting ? undefined : newTerminal,
      openWith: starting ? undefined : newTerminalWith,
      externalApps: externalTerminals.apps,
      openExternal: externalTerminals.open,
      kill: killTerminal,
    }),
    [
      terminals,
      requestedTerminal,
      otherTerminals,
      showTerminal,
      profiles,
      defaultProfile,
      starting,
      newTerminal,
      newTerminalWith,
      externalTerminals.apps,
      externalTerminals.open,
      killTerminal,
    ],
  )
  const agents = useMemo((): AgentPort => ({ ...native?.agents }), [native])
  const settings = useMemo(
    (): SettingsPort => ({ ...native?.settings, layers }),
    [native, layers],
  )

  return (
    <WorkbenchPage
      app={app}
      connection={connection}
      engines={engines}
      workspaces={workspacePort}
      files={files}
      terminals={terminalPort}
      agents={agents}
      settings={settings}
    />
  )
}
