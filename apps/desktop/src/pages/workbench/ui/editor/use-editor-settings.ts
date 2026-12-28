import { createContext, useContext } from 'react'
import { PanelState, SettingsPorts } from '../ports'
import { resolveEditorSettings } from '../../model/settings'

/**
 * The word wrap of the tab of an editor (Toggle word wrap), which takes the
 * place of the setting of the editor; none follows the setting.
 */
export const TabWordWrap = createContext<boolean | undefined>(undefined)

/** The settings of an editor of a file of `worktree`, in its tab. */
export function useEditorSettings(worktree?: string) {
  const { appearance } = useContext(PanelState)
  const { layers } = useContext(SettingsPorts)
  const wordWrap = useContext(TabWordWrap)
  const workspace = layers?.find((layer) => layer.id === 'workspace')
  const project = worktree
    ? layers?.find((layer) => layer.worktrees?.includes(worktree))
    : undefined
  const settings = resolveEditorSettings(
    appearance,
    workspace?.editor,
    project?.editor,
  )
  return { ...settings, wordWrap: wordWrap ?? settings.wordWrap }
}
