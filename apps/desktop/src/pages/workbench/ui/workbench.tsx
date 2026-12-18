import { useCallback, useMemo, useState } from 'react'
import {
  agentHome,
  gitSource,
  listAgents,
  isTauri,
  openExternalEntry,
  openLink,
  type WindowControls,
} from '@/shared/api'
import type { Platform } from '@/shared/lib'
import { appSettings } from '../api/app-settings'
import { appUpdates } from '../api/app-updates'
import { browserPages } from '../api/browser-pages'
import { engineConnections } from '../api/engine-connections'
import { useEngineExplorer } from '../api/engine-explorer'
import { engineFiles } from '../api/engine-files'
import { useEngineProjects } from '../api/engine-projects'
import { engineMail, engineUsage, worktreeWatch } from '../api/engine-stream'
import { WorkspaceJournal } from '../model/workspace-journal'
import { useEngineTerminals, useSessionList } from '../api/engine-terminals'
import { useEngineWorkspace } from '../api/engine-workspace'
import { useExternalTerminals } from '../api/external-terminals'
import { systemMenuBar } from '../api/menu-bar'
import { useSettingsLayers } from '../api/settings-layers'
import type { WorkspaceView } from '../model/workspace-tabs'
import { WorkbenchPage } from './workbench-page'

interface WorkbenchProps {
  platform: Platform
  /** The native window, or none in a browser. */
  windowControls?: WindowControls
}

/** The workbench page on the engine and the app core. */
export function Workbench({ platform, windowControls }: WorkbenchProps) {
  const [journal] = useState(() => new WorkspaceJournal())
  const list = useSessionList()
  const workspaces = useEngineWorkspace(journal, list.refresh)
  const current = workspaces.workspace
  const { repositories, errors, explorer } = useEngineExplorer(
    current?.projects ?? [],
  )
  const projectErrors = workspaces.openError
    ? [workspaces.openError, ...errors]
    : errors
  const { projects, engineError, engineVersion, createProject } =
    useEngineProjects()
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
  const terminalFolder = useCallback(() => {
    const worktrees = repositories?.[0]?.worktrees ?? []
    return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])
      ?.path
  }, [repositories])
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
  } = useEngineTerminals(terminalFolder, terminalWorkspace, profilesFor, list)
  const externalTerminals = useExternalTerminals(terminalFolder)

  return (
    <WorkbenchPage
      platform={platform}
      journal={journal}
      syncProblem={workspaces.syncProblem}
      terminalProblem={problem}
      windowControls={windowControls}
      projects={projects}
      engineError={engineError}
      engineVersion={engineVersion}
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
      recentWorkspaces={workspaces.recentWorkspaces}
      onOpenRecentWorkspace={workspaces.openRecent}
      onOpenWorkspace={workspaces.openWorkspace}
      onAddProject={workspaces.addProject}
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
      changes={isTauri() ? worktreeWatch : undefined}
      engines={isTauri() ? engineConnections : undefined}
      mail={isTauri() ? engineMail : undefined}
      listAgents={isTauri() ? listAgents : undefined}
      agentUsage={isTauri() ? engineUsage : undefined}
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
      onOpenExternalEntry={isTauri() ? openExternalEntry : undefined}
      onKillTerminal={killTerminal}
    />
  )
}
