import { queryOptions } from '@tanstack/react-query'
import type {
  LocalSharing,
  ShareStatus,
  SharingAction,
  SharingState,
} from '@/shared/api'

/**
 * The recent workspaces of the local engine with what the other devices see
 * of each one, which Settings > Engine and the Workspaces view read
 * (`docs/architecture/peers.md`, "Shared workspaces", rule 13).
 */
export const sharingKey = ['local-sharing'] as const

/** The read of the list through the sharing port of Settings > Engine. */
export const sharingQuery = (sharing: LocalSharing) =>
  queryOptions<SharingState>({
    queryKey: sharingKey,
    queryFn: () => sharing.change({ action: 'readSharing' }),
    retry: false,
    refetchOnWindowFocus: false,
  })

/** The words of each status, and the action that changes it. */
export const shareStatuses: Record<
  ShareStatus,
  { label: string; action: string; change: SharingAction['action'] }
> = {
  shared: { label: 'Shared', action: 'Hide', change: 'hideWorkspace' },
  hidden: { label: 'Hidden', action: 'Show', change: 'showWorkspace' },
  notShared: { label: 'Not shared', action: 'Share', change: 'shareWorkspace' },
}

/**
 * The number of the workspaces in each status, such as
 * "3 shared, 1 hidden, 2 not shared", without a status that has none. The
 * counts name statuses and no noun, so no plural form applies.
 */
export function sharingSummary(workspaces: SharingState['workspaces']) {
  if (!workspaces.length) return 'No recent workspaces'
  return (Object.keys(shareStatuses) as ShareStatus[])
    .flatMap((status) => {
      const count = workspaces.filter(
        (workspace) => workspace.status === status,
      ).length
      return count
        ? [`${count} ${shareStatuses[status].label.toLowerCase()}`]
        : []
    })
    .join(', ')
}
