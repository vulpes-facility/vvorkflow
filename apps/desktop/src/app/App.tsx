import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import type { WorkspaceView } from '@/pages/workbench'
import { WorkbenchPage } from '@/pages/workbench'
import { currentWindowControls, isTauri, openLink } from '@/shared/api'
import {
  applyColorScheme,
  detectPlatform,
  useSystemColorScheme,
} from '@/shared/lib'
import { useEngineExplorer } from './engine-explorer'
import { appSettings } from './app-settings'
import { appUpdates } from './app-updates'
import { browserPages } from './browser-pages'
import { engineConnections } from './engine-connections'
import { engineFiles } from './engine-files'
import { worktreeWatch } from './engine-stream'
import { useEngineProjects } from './engine-projects'
import { useEngineTerminals } from './engine-terminals'
import { useEngineWorkspace } from './engine-workspace'
import { useSettingsLayers } from './settings-layers'
import { useExternalTerminals } from './external-terminals'

export function App() {
  const platform = useMemo(() => detectPlatform(navigator.userAgent), [])
  const windowControls = useMemo(() => currentWindowControls(), [])
  const systemScheme = useSystemColorScheme()
  // The color theme of the settings, or the theme of the system.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: appSettings.read,
    enabled: isTauri(),
  })
  const theme = settings.data?.colorTheme ?? 'system'
  const colorScheme = theme === 'system' ? systemScheme : theme
  const workspaces = useEngineWorkspace()
  const current = workspaces.workspace
  const { repositories, errors, explorer } = useEngineExplorer(
    current?.projects ?? [],
  )
  const projectErrors = workspaces.openError
    ? [workspaces.openError, ...errors]
    : errors
  const { projects, engineError, createProject } = useEngineProjects()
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
  // A new terminal starts in the worktree of the first project of the
  // current workspace, or in the projects root.
  const terminalFolder = useCallback(() => {
    const worktrees = repositories?.[0]?.worktrees ?? []
    return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])
      ?.path
  }, [repositories])
  const {
    terminals,
    otherTerminals,
    showTerminal,
    profiles,
    defaultProfile,
    newTerminal,
    newTerminalWith,
    killTerminal,
  } = useEngineTerminals(terminalFolder, terminalWorkspace, profilesFor)
  const externalTerminals = useExternalTerminals(terminalFolder)

  useEffect(
    () => applyColorScheme(document.documentElement, colorScheme),
    [colorScheme],
  )

  return (
    <WorkbenchPage
      platform={platform}
      windowControls={windowControls}
      projects={projects}
      engineError={engineError}
      onOpenProject={(project) => openPath(project.id)}
      onCreateProject={
        createProject &&
        (async (name, signal) => {
          const project = await createProject(name)
          // The user closed the dialog before the answer: the project is in
          // the list, and does not open.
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
        ((repository) => {
          if (repository.project) workspaces.removeProject?.(repository.project)
        })
      }
      explorer={explorer}
      files={isTauri() ? engineFiles : undefined}
      changes={isTauri() ? worktreeWatch : undefined}
      engines={isTauri() ? engineConnections : undefined}
      settings={isTauri() ? appSettings : undefined}
      settingsLayers={layers}
      browser={isTauri() ? browserPages : undefined}
      updates={isTauri() ? appUpdates : undefined}
      onOpenLink={
        isTauri() ? (url) => void openLink(url).catch(() => {}) : undefined
      }
      onOpenFolder={workspaces.openFolder}
      terminals={terminals}
      otherTerminals={otherTerminals}
      onShowTerminal={showTerminal}
      terminalProfiles={profiles}
      defaultTerminalProfile={defaultProfile}
      onNewTerminal={newTerminal}
      onNewTerminalWith={newTerminalWith}
      externalTerminals={externalTerminals.apps}
      onOpenExternalTerminal={externalTerminals.open}
      onKillTerminal={killTerminal}
    />
  )
}
