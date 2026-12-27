import { useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  aboutApp,
  thirdPartyNotices,
  agentHome,
  gitSource,
  listAgents,
  isTauri,
  openExternalEntry,
  externalEntryApps,
  openLink,
  remoteFileClass,
  setWindowTitle,
  type WindowControls,
} from '@/shared/api'
import { errorText, type Platform } from '@/shared/lib'
import { appSettings } from '../api/app-settings'
import { appUpdates } from '../api/app-updates'
import { browserPages } from '../api/browser-pages'
import { engineConnections } from '../api/engine-connections'
import { projectQuery, useEngineExplorer } from '../api/engine-explorer'
import { engineFiles, engineLooseFiles } from '../api/engine-files'
import { chooseSavePath } from '../api/save-dialog'
import { fileDrops } from '../api/file-drops'
import { useEngineProjects } from '../api/engine-projects'
import {
  engineLaunches,
  engineMail,
  engineUsage,
  ideWatch,
  recovery,
  worktreeWatch,
} from '../api/engine-stream'
import { terminalWorktree } from '../model/terminal-owner'
import { WorkspaceJournal } from '../model/workspace-journal'
import { useEngineTerminals, useSessionList } from '../api/engine-terminals'
import { useEngineWorkspace } from '../api/engine-workspace'
import { useEngineWorkspaces } from '../api/engine-workspaces'
import { displayPath } from '../model/display-path'
import { useExternalTerminals } from '../api/external-terminals'
import { systemMenuBar } from '../api/menu-bar'
import { useSettingsLayers } from '../api/settings-layers'
import type { WorkspaceView } from '../model/workspace-tabs'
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
  // The Welcome tab shows the recent workspaces of this window's engine.
  const recent = workspaceList?.groups.find((group) => group.current)
  const recentWorkspaces = useMemo(
    () =>
      (recent?.entries ?? []).map((entry) => ({
        id: entry.key,
        name: entry.name,
        detail: displayPath(entry.path),
        file: entry.file,
        path: entry.path,
      })),
    [recent],
  )
  const { openPath: openWorkspacePath } = workspaces
  const openRecent = useCallback(
    (workspace: { id: string }) =>
      openWorkspacePath(
        recentWorkspaces.find(({ id }) => id === workspace.id)?.path ??
          workspace.id,
      ),
    [recentWorkspaces, openWorkspacePath],
  )
  const current = workspaces.workspace
  // The window gets the actions of agents in the workspace that it shows.
  const key = current?.key
  useEffect(() => {
    if (isTauri()) ideWatch.watch(key)
  }, [key])
  const { repositories, errors, explorer } = useEngineExplorer(
    current?.projects ?? [],
  )
  const projectErrors = workspaces.openError
    ? [workspaces.openError, ...errors]
    : errors
  const {
    projects,
    engineError,
    engineVersion,
    engineRelease,
    engineProtocol,
    createProject,
  } = useEngineProjects()
  const { openPath, saveState, continues } = workspaces
  const workspace: WorkspaceView | undefined = useMemo(
    () =>
      current && {
        key: current.key,
        state: current.state,
        continues,
        save: saveState,
      },
    [current, continues, saveState],
  )
  const { layers, profilesFor } = useSettingsLayers(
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
            .fetchQuery({ ...projectQuery(project), staleTime: Infinity })
            .catch(() => undefined),
        ),
      )
      const worktree = terminalWorktree(opened, viewed)
      if (!worktree) throw new Error('No project of this workspace is open.')
      return worktree
    },
    [projectsOfWorkspace, queryClient],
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

  return (
    <WorkbenchPage
      platform={platform}
      context={context}
      journal={journal}
      baseProblem={baseProblem}
      reconnecting={reconnecting}
      connectionRefused={connectionRefused}
      syncProblem={workspaces.syncProblem}
      switching={workspaces.switching}
      terminalProblem={problem}
      windowControls={windowControls}
      projects={projects}
      engineError={engineError}
      engineVersion={engineVersion}
      engineRelease={engineRelease}
      engineProtocol={engineProtocol}
      about={isTauri() ? aboutApp : undefined}
      notices={isTauri() ? thirdPartyNotices : undefined}
      onOpenProject={(project) => openPath(project.id)}
      onCreateProject={
        createProject &&
        (async (name, signal) => {
          const project = await createProject(name)
          if (!signal.aborted) openPath(project.path)
        })
      }
      repositories={repositories}
      projectErrors={projectErrors}
      workspace={workspace}
      recentWorkspaces={recentWorkspaces}
      onOpenRecentWorkspace={workspaceList && openRecent}
      workspaceList={workspaceList}
      onOpenWorkspace={workspaces.openWorkspace}
      onAddProject={workspaces.addProject}
      onAddFolder={workspaces.addFolder}
      onOpenPath={isTauri() ? openPath : undefined}
      fileDrops={isTauri() ? fileDrops : undefined}
      onRemoveProject={
        workspaces.removeProject &&
        ((repository, detached) =>
          repository.project
            ? workspaces.removeProject?.(repository.project, detached)
            : undefined)
      }
      git={isTauri() ? gitSource : undefined}
      explorer={explorer}
      files={isTauri() ? engineFiles : undefined}
      looseFiles={isTauri() ? engineLooseFiles : undefined}
      chooseSavePath={isTauri() ? chooseSavePath : undefined}
      changes={isTauri() ? worktreeWatch : undefined}
      agentActions={isTauri() ? ideWatch : undefined}
      engines={isTauri() ? engineConnections : undefined}
      mail={isTauri() ? engineMail : undefined}
      listAgents={isTauri() ? listAgents : undefined}
      agentUsage={isTauri() ? engineUsage : undefined}
      agentLaunches={isTauri() ? engineLaunches : undefined}
      agentHome={isTauri() ? agentHome : undefined}
      settings={isTauri() ? appSettings : undefined}
      settingsLayers={layers}
      browser={isTauri() ? browserPages : undefined}
      updates={isTauri() ? appUpdates : undefined}
      menuBar={isTauri() && platform === 'macos' ? systemMenuBar : undefined}
      onOpenLink={
        isTauri() ? (url) => void openLink(url).catch(() => {}) : undefined
      }
      onOpenFolder={workspaces.openFolder}
      terminals={terminals}
      requestedTerminal={requestedTerminal}
      otherTerminals={otherTerminals}
      onShowTerminal={showTerminal}
      terminalProfiles={profiles}
      defaultTerminalProfile={defaultProfile}
      onNewTerminal={workspaces.starting ? undefined : newTerminal}
      onNewTerminalWith={workspaces.starting ? undefined : newTerminalWith}
      externalTerminals={externalTerminals.apps}
      onOpenExternalTerminal={externalTerminals.open}
      externalEntryApps={isTauri() ? externalEntryApps : undefined}
      onOpenExternalEntry={isTauri() ? openExternalEntry : undefined}
      onRemoteFileClass={isTauri() ? remoteFileClass : undefined}
      onKillTerminal={killTerminal}
    />
  )
}
