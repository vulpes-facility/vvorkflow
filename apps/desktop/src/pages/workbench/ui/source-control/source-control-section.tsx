import { GitBranch } from 'lucide-react'
import type { ComponentProps } from 'react'
import { EmptyState } from '@/shared/ui'
import type { TabOpener } from '../editor-area/tab-opener'
import { SourceControl } from './source-control'

type ViewProps = ComponentProps<typeof SourceControl>

/**
 * The Source Control view of the side bar, for the worktrees of Git, or its
 * empty state. `scope` names the open worktrees: a new scope starts the view
 * again.
 */
export function SourceControlSection({
  source,
  scope,
  opener,
  trees,
  ...view
}: Omit<ViewProps, 'source' | 'open'> & {
  source?: ViewProps['source']
  scope: string
  opener: TabOpener
}) {
  return source && trees.length > 0 ? (
    <SourceControl
      key={scope}
      source={source}
      trees={trees}
      open={(tree, path, way, comparison) => {
        if (comparison) opener.review(tree, path, comparison, way)
        else opener.file(tree, path, way)
      }}
      {...view}
    />
  ) : (
    <EmptyState icon={GitBranch} title="No Git repository open" />
  )
}
