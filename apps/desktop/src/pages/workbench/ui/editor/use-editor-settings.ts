import { useContext } from 'react'
import { PageProps } from '../page-props'
import { resolveEditorSettings } from '../../model/settings'

export function useEditorSettings(worktree?: string) {
  const page = useContext(PageProps)
  const layers = page?.settingsLayers
  const workspace = layers?.find((layer) => layer.id === 'workspace')
  const project = worktree
    ? layers?.find((layer) => layer.worktrees?.includes(worktree))
    : undefined
  return resolveEditorSettings(
    page?.appearance,
    workspace?.editor,
    project?.editor,
  )
}
