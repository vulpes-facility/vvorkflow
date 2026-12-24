import { createContext, useContext } from 'react'
import { PageProps } from '../page-props'
import { resolveEditorSettings } from '../../model/settings'

/**
 * The word wrap of the tab of an editor (Toggle word wrap), which takes the
 * place of the setting of the editor; none follows the setting.
 */
export const TabWordWrap = createContext<boolean | undefined>(undefined)

/** The settings of an editor of a file of `worktree`, in its tab. */
export function useEditorSettings(worktree?: string) {
  const page = useContext(PageProps)
  const wordWrap = useContext(TabWordWrap)
  const layers = page?.settingsLayers
  const workspace = layers?.find((layer) => layer.id === 'workspace')
  const project = worktree
    ? layers?.find((layer) => layer.worktrees?.includes(worktree))
    : undefined
  const settings = resolveEditorSettings(
    page?.appearance,
    workspace?.editor,
    project?.editor,
  )
  return { ...settings, wordWrap: wordWrap ?? settings.wordWrap }
}
