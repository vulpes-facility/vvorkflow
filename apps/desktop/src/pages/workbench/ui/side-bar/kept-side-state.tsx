import { useState, type ReactNode } from 'react'
import type { WorkspaceTabs } from '../../model/workspace-tabs'

/** The state of the side bar views that the journal keeps. */
export type KeptSide = Pick<WorkspaceTabs, 'expanded' | 'search'>

/**
 * Reads the state that the journal keeps for a view of the side bar once,
 * when the view mounts, because the journal changes it outside React.
 */
export function KeptSideState({
  read,
  children,
}: {
  read: () => KeptSide | undefined
  children: (kept: KeptSide | undefined) => ReactNode
}) {
  const [kept] = useState(read)
  return children(kept)
}
