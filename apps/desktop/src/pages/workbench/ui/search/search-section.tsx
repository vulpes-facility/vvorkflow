import { Search } from 'lucide-react'
import type { ComponentProps } from 'react'
import { EmptyState } from '@/shared/ui'
import { worktreeName } from '../../model/display-path'
import type { ExplorerRepository } from '../../model/explorer'
import type { TabOpener } from '../editor-area/tab-opener'
import { KeptSideState, type KeptSide } from '../side-bar/kept-side-state'
import { SearchView } from './search-view'

type ViewProps = ComponentProps<typeof SearchView>

/**
 * The Search view of the side bar, over the worktrees of the open
 * repositories, or its empty state when the engine cannot search.
 */
export function SearchSection({
  search,
  repositories,
  kept,
  opener,
  ...view
}: Omit<ViewProps, 'search' | 'worktrees' | 'initial' | 'onOpen'> & {
  search?: ViewProps['search']
  repositories: ExplorerRepository[]
  /** The scope of the view, and the state of the view that it keeps. */
  kept: { key: string; read: () => KeptSide | undefined }
  /** The tabs open the files of the engine; else a match opens nothing. */
  opener?: TabOpener
}) {
  return search ? (
    <KeptSideState key={kept.key} read={kept.read}>
      {(state) => (
        <SearchView
          {...view}
          initial={state?.search}
          worktrees={repositories.flatMap(({ worktrees }) =>
            worktrees.map(({ path }) => ({ path, name: worktreeName(path) })),
          )}
          search={search}
          onOpen={(worktree, path, open, match) =>
            opener?.file(
              worktree,
              path,
              open,
              match && {
                line: match.line,
                column: match.column,
                length: match.length,
                at: Date.now(),
              },
            )
          }
        />
      )}
    </KeptSideState>
  ) : (
    <EmptyState icon={Search} title="Nothing to search" />
  )
}
