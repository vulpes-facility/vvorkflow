import { useContext, useRef, useCallback } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { JournalContext } from '../../model/workspace-journal'
import type { ViewerSnapshot } from '../../model/workspace-tabs'

/** Persist only the position, never the document or a search index. */
export function useViewer(
  panel: DockviewPanelApi,
  initial?: ViewerSnapshot,
  onPosition?: (snapshot: ViewerSnapshot) => void,
) {
  const journal = useContext(JournalContext)
  const position = useRef(initial ?? { page: 1, zoom: 100, top: 0, left: 0 })
  const remember = useCallback(
    (change: Partial<ViewerSnapshot>) => {
      const current = position.current
      if (
        !Object.entries(change).some(
          ([name, value]) => current[name as keyof ViewerSnapshot] !== value,
        )
      )
        return
      position.current = { ...current, ...change }
      if (onPosition) return onPosition(position.current)
      panel.updateParameters({ viewer: position.current })
      journal?.changed()
    },
    [panel, journal, onPosition],
  )
  return { position, remember }
}
