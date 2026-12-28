import { create } from 'zustand'
import type { ViewId } from './views'

interface LayoutState {
  view: ViewId
  /** Whether the side bar is open. A closed side bar takes no width. */
  sideBarOpen: boolean
  showView: (view: ViewId) => void
  /**
   * Counts the requests to move the focus into the side bar. The side bar
   * that shows takes each request once, after it shows.
   */
  focusRequest: number
  /** The last request that a side bar took, which a new side bar never takes again. */
  focusTaken: number
  takeFocus: (request: number) => void
  /** Shows a view, and moves the focus to its first tab stop. */
  focusView: (view: ViewId) => void
  setSideBarOpen: (open: boolean) => void
  /**
   * Selects a view from the activity bar. Selecting the view that is already
   * open closes the side bar; any other selection opens it.
   */
  selectView: (view: ViewId) => void
  toggleSideBar: () => void
}

/**
 * The focus request that a side bar that shows now takes, or 0 for none: a
 * side bar that shows again, as the drawer of a narrow window, never takes a
 * request that an earlier side bar took.
 */
export function pendingFocusRequest(
  state: Pick<LayoutState, 'focusRequest' | 'focusTaken'>,
): number {
  return state.focusRequest > state.focusTaken ? state.focusRequest : 0
}

/** The layout of the workbench that the user changes: the side bar and its view. */
export const useLayout = create<LayoutState>((set, get) => ({
  view: 'explorer',
  sideBarOpen: true,
  showView: (view) => set({ view, sideBarOpen: true }),
  focusRequest: 0,
  focusTaken: 0,
  takeFocus: (request) =>
    set({ focusTaken: Math.max(get().focusTaken, request) }),
  focusView: (view) =>
    set({ view, sideBarOpen: true, focusRequest: get().focusRequest + 1 }),
  setSideBarOpen: (sideBarOpen) => set({ sideBarOpen }),
  selectView: (view) => {
    const { view: current, sideBarOpen } = get()
    set(
      view === current && sideBarOpen
        ? { sideBarOpen: false }
        : { view, sideBarOpen: true },
    )
  },
  toggleSideBar: () => set({ sideBarOpen: !get().sideBarOpen }),
}))
