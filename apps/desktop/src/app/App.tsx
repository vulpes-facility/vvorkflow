import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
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
  const { repositories, explorer, onOpenFolder, openPath } = useEngineExplorer()
  const { projects, engineError, createProject, stopOtherEngine } =
    useEngineProjects()
  // A new terminal starts in the worktree of the first open folder, or in the
  // projects root.
  const terminalFolder = useCallback(() => {
    const worktrees = repositories?.[0]?.worktrees ?? []
    return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])
      ?.path
  }, [repositories])
  const {
    terminals,
    profiles,
    defaultProfile,
    newTerminal,
    newTerminalWith,
    killTerminal,
  } = useEngineTerminals(terminalFolder)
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
      explorer={explorer}
      files={isTauri() ? engineFiles : undefined}
      changes={isTauri() ? worktreeWatch : undefined}
      engines={isTauri() ? engineConnections : undefined}
      settings={isTauri() ? appSettings : undefined}
      browser={isTauri() ? browserPages : undefined}
      updates={isTauri() ? appUpdates : undefined}
      onOpenLink={
        isTauri() ? (url) => void openLink(url).catch(() => {}) : undefined
      }
      onOpenFolder={onOpenFolder}
      terminals={terminals}
      terminalProfiles={profiles}
      defaultTerminalProfile={defaultProfile}
      onNewTerminal={newTerminal}
      onNewTerminalWith={newTerminalWith}
      externalTerminals={externalTerminals.apps}
      onOpenExternalTerminal={externalTerminals.open}
      onKillTerminal={killTerminal}
      onStopOtherEngine={stopOtherEngine}
    />
  )
}
