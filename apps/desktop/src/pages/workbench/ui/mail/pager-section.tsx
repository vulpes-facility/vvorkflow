import { FolderOpen } from 'lucide-react'
import type { ComponentProps } from 'react'
import { EmptyState } from '@/shared/ui'
import { MailView } from './mail-view'

/**
 * The Pager view of the side bar, which needs a workspace and the Pager of
 * the engine (`available`).
 */
export function PagerSection({
  workspace,
  available,
  ...view
}: ComponentProps<typeof MailView> & {
  workspace: boolean
  available: boolean
}) {
  return workspace && available ? (
    <MailView {...view} />
  ) : (
    <EmptyState
      icon={FolderOpen}
      title={workspace ? 'Pager unavailable' : 'Open a workspace to see Pager'}
    />
  )
}
