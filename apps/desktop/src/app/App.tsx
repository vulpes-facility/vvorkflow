import { useCallback, useEffect, useMemo } from 'react'
import { WorkbenchPage } from '@/pages/workbench'
import { currentWindowControls, isTauri, openLink } from '@/shared/api'
import {
  applyColorScheme,
  detectPlatform,
  useSystemColorScheme,
} from '@/shared/lib'
import { useEngineExplorer } from './engine-explorer'
import { engineConnections } from './engine-connections'
import { engineFiles } from './engine-files'
import { worktreeWatch } from './engine-stream'
import { useEngineProjects } from './engine-projects'
import { useEngineTerminals } from './engine-terminals'

export function App() {
  const platform = useMemo(() => detectPlatform(navigator.userAgent), [])
  const windowControls = useMemo(() => currentWindowControls(), [])
  const colorScheme = useSystemColorScheme()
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
  const { terminals, newTerminal, killTerminal } =
    useEngineTerminals(terminalFolder)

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
      onOpenLink={
        isTauri() ? (url) => void openLink(url).catch(() => {}) : undefined
      }
      onOpenFolder={onOpenFolder}
      terminals={terminals}
      onNewTerminal={newTerminal}
      onKillTerminal={killTerminal}
      onStopOtherEngine={stopOtherEngine}
    />
  )
}
