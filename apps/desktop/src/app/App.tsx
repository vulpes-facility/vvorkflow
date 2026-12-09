import { useEffect, useMemo } from 'react'
import { WorkbenchPage } from '@/pages/workbench'
import { currentWindowControls, isTauri } from '@/shared/api'
import {
  applyColorScheme,
  detectPlatform,
  useSystemColorScheme,
} from '@/shared/lib'
import { useEngineExplorer } from './engine-explorer'
import { engineFiles } from './engine-files'
import { useEngineProjects } from './engine-projects'

export function App() {
  const platform = useMemo(() => detectPlatform(navigator.userAgent), [])
  const windowControls = useMemo(() => currentWindowControls(), [])
  const colorScheme = useSystemColorScheme()
  const { repositories, explorer, onOpenFolder, openPath } = useEngineExplorer()
  const { projects, engineError, createProject } = useEngineProjects()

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
      onOpenFolder={onOpenFolder}
    />
  )
}
