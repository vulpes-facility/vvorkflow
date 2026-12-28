import type { DockviewApi } from 'dockview-react'
import type { CloseGuard } from '../../model/close-guard'
import type { GroupZone } from '../../model/explorer-drag'
import type { RowOpen } from '../../model/row-open'
import type { Reveal } from '../editor/reveal'
import {
  openDropped,
  openFile,
  openFilesTogether,
  openReview,
  type OpenWay,
} from './tabs'

/** A file of a worktree. */
interface WorktreeFile {
  worktree: string
  path: string
}

/**
 * How a view of the side bar or the palette opens tabs, with no access to
 * dockview.
 */
export interface TabOpener {
  /**
   * Opens a file as a row asks: in the preview tab of the active group while
   * the setting is on, to the side, or in a normal tab (`keep`, the default).
   */
  file: (
    worktree: string | undefined,
    path: string,
    open?: RowOpen,
    reveal?: Reveal,
  ) => void
  /** Opens the review of a file against `comparison`. */
  review: (
    worktree: string,
    path: string,
    comparison: string,
    open: RowOpen,
  ) => void
  /** Opens files in normal tabs to the side. */
  toSide: (files: WorktreeFile[]) => void
  /** Opens dropped files in the group and the zone of the drop. */
  dropped: (files: WorktreeFile[], at: Element, zone: GroupZone) => void
}

/**
 * The opener of the tabs of the editor area. `openTab` gives the dockview
 * API, after it closes the drawer of a narrow window, so that the tab shows
 * and takes the focus.
 */
export function tabOpener(
  openTab: (open: (api: DockviewApi) => void) => void,
  previewTabs: boolean,
  guard: CloseGuard,
): TabOpener {
  // The way of an open of a row, after the setting of preview tabs.
  const way = (open: RowOpen): OpenWay => {
    if (open === 'side') return { side: true }
    return open === 'preview' && previewTabs ? { preview: true, guard } : {}
  }
  return {
    file: (worktree, path, open = 'keep', reveal) =>
      openTab((api) => openFile(api, worktree, path, { reveal, ...way(open) })),
    review: (worktree, path, comparison, open) =>
      openTab((api) => openReview(api, worktree, path, comparison, way(open))),
    toSide: (files) =>
      openTab((api) => openFilesTogether(api, files, { side: true })),
    dropped: (files, at, zone) =>
      openTab((api) => openDropped(api, files, at, zone)),
  }
}
