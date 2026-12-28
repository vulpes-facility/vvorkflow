import { Layers } from 'lucide-react'
import type { ComponentProps } from 'react'
import { EmptyState } from '@/shared/ui'
import { WorkspacesView } from './workspaces-view'

type ViewProps = ComponentProps<typeof WorkspacesView>

/** The Workspaces view of the side bar, or its empty state with no list. */
export function WorkspacesSection({
  list,
  ...view
}: Omit<ViewProps, 'list'> & { list?: ViewProps['list'] }) {
  return list ? (
    <WorkspacesView list={list} {...view} />
  ) : (
    <EmptyState icon={Layers} title="Workspaces unavailable" />
  )
}
