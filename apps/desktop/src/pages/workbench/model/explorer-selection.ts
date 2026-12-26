import {
  placeOf,
  survivingRow,
  type RowPlace,
  type VisibleRow,
} from './explorer'

/** The tab stop, selection and fixed end of a range can be different rows. */
export interface ExplorerSelectionState {
  focusedId?: string
  selectedIds: ReadonlySet<string>
  anchorId?: string
}

export function selectClick(id: string): ExplorerSelectionState {
  return { focusedId: id, selectedIds: new Set([id]), anchorId: id }
}

export function selectToggle(
  state: ExplorerSelectionState,
  id: string,
): ExplorerSelectionState {
  const selectedIds = new Set(state.selectedIds)
  if (!selectedIds.delete(id)) selectedIds.add(id)
  return { focusedId: id, selectedIds, anchorId: id }
}

export function selectRange(
  state: ExplorerSelectionState,
  rows: VisibleRow[],
  id: string,
  additive = false,
): ExplorerSelectionState {
  const end = rows.findIndex(({ node }) => node.id === id)
  if (end < 0) return state
  const anchorId = state.anchorId ?? state.focusedId ?? id
  const start = rows.findIndex(({ node }) => node.id === anchorId)
  const selectedIds = new Set(additive ? state.selectedIds : undefined)
  if (start < 0) {
    selectedIds.add(id)
    return { focusedId: id, selectedIds, anchorId: id }
  }
  for (let i = Math.min(start, end); i <= Math.max(start, end); i++)
    selectedIds.add(rows[i]!.node.id)
  return { focusedId: id, selectedIds, anchorId }
}

export function selectAll(
  state: ExplorerSelectionState,
  rows: VisibleRow[],
): ExplorerSelectionState {
  const focusedId = state.focusedId ?? rows[0]?.node.id
  return {
    focusedId,
    selectedIds: new Set(rows.map(({ node }) => node.id)),
    anchorId: focusedId,
  }
}

export function selectMove(
  state: ExplorerSelectionState,
  rows: VisibleRow[],
  id: string,
  extend: boolean,
) {
  return extend ? selectRange(state, rows, id) : selectClick(id)
}

export function selectContextMenu(
  state: ExplorerSelectionState,
  id: string,
): ExplorerSelectionState {
  return state.selectedIds.has(id)
    ? { ...state, focusedId: id }
    : selectClick(id)
}

/** A collapsed branch must not leave hidden entries in the next operation. */
export function reconcileSelection(
  state: ExplorerSelectionState,
  previous: VisibleRow[],
  next: VisibleRow[],
): ExplorerSelectionState {
  const visible = new Set(next.map(({ node }) => node.id))
  const { focusedId, anchorId } = state
  const focused =
    focusedId && !visible.has(focusedId)
      ? survivingRow(previous, next, focusedId)
      : (focusedId ?? next[0]?.node.id)
  if (
    focused &&
    focusedId &&
    focused !== focusedId &&
    state.selectedIds.size === 1 &&
    state.selectedIds.has(focusedId)
  )
    return selectClick(focused)
  const selectedIds = new Set<string>()
  for (const id of state.selectedIds) if (visible.has(id)) selectedIds.add(id)
  return {
    focusedId: focused,
    selectedIds,
    anchorId: anchorId && !visible.has(anchorId) ? focused : anchorId,
  }
}

/** Path and Open commands keep all selected places in the order of the tree. */
export function orderedSelectedPlaces(
  rows: VisibleRow[],
  selectedIds: ReadonlySet<string>,
) {
  const places: RowPlace[] = []
  for (const { node } of rows) {
    if (!selectedIds.has(node.id)) continue
    const place = placeOf(node)
    if (place) places.push(place)
  }
  return places
}

/** File operations include a selected folder once, with its entire subtree. */
export function topmostSelectedPlaces(
  rows: VisibleRow[],
  selectedIds: ReadonlySet<string>,
) {
  const places: RowPlace[] = []
  let folderLevel: number | undefined
  for (const { node, level } of rows) {
    if (folderLevel !== undefined && level > folderLevel) continue
    folderLevel = undefined
    if (!selectedIds.has(node.id)) continue
    const place = placeOf(node)
    if (!place?.path) continue
    places.push(place)
    if (place.kind === 'folder') folderLevel = level
  }
  return places
}
