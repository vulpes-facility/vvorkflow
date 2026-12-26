import { useContext } from 'react'
import { ContextMenuItem } from '@/shared/ui'
import { revealName } from '../model/explorer'
import { commandName } from '../model/shortcuts'
import { TabActions } from '../model/tab-actions'
import { PageProps } from './page-props'

/**
 * The items of a menu for the path of a file (`TabActions`): Copy path, and
 * for a file of a worktree Copy relative path and, when the file is there
 * (`reveal`), Reveal in Explorer and the reveal in the file manager of the
 * system. A user instruction has no worktree.
 */
export function PathMenuItems({
  worktree,
  path,
  reveal = true,
}: {
  worktree: string | undefined
  path: string
  reveal?: boolean
}) {
  const { copyPath, revealInExplorer, revealInOs } = useContext(TabActions)
  const platform = useContext(PageProps)?.platform ?? 'linux'
  const tree = worktree
  return (
    <>
      {copyPath && (
        <ContextMenuItem onClick={() => copyPath(tree, path, false)}>
          {commandName('copy-path')}
        </ContextMenuItem>
      )}
      {copyPath && tree !== undefined && (
        <ContextMenuItem onClick={() => copyPath(tree, path, true)}>
          {commandName('copy-relative-path')}
        </ContextMenuItem>
      )}
      {reveal && revealInExplorer && tree !== undefined && (
        <ContextMenuItem onClick={() => revealInExplorer(tree, path)}>
          {commandName('reveal-in-explorer')}
        </ContextMenuItem>
      )}
      {reveal && revealInOs && tree !== undefined && (
        <ContextMenuItem onClick={() => revealInOs(tree, path)}>
          {revealName(platform)}
        </ContextMenuItem>
      )}
    </>
  )
}
