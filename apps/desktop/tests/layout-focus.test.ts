import { beforeEach, expect, it } from 'vitest'
import {
  pendingFocusRequest,
  useLayout,
} from '../src/pages/workbench/model/layout'

// A side bar takes each request to move the focus into it once, so a side
// bar that shows again, as the drawer of a narrow window, never moves the
// focus of a later action (docs/architecture/workbench.md, "Workspaces
// view", rule 11).
beforeEach(() => useLayout.setState({ focusRequest: 0, focusTaken: 0 }))

it('gives a focus request to the side bar that shows until it takes it', () => {
  expect(pendingFocusRequest(useLayout.getState())).toBe(0)
  useLayout.getState().focusView('workspaces')
  const request = pendingFocusRequest(useLayout.getState())
  expect(request).toBe(1)
  useLayout.getState().takeFocus(request)
  expect(pendingFocusRequest(useLayout.getState())).toBe(0)
  // A view that only shows makes no request.
  useLayout.getState().showView('explorer')
  expect(pendingFocusRequest(useLayout.getState())).toBe(0)
  useLayout.getState().focusView('search')
  expect(pendingFocusRequest(useLayout.getState())).toBe(2)
})

it('never takes back a request that a newer one replaced', () => {
  useLayout.getState().focusView('workspaces')
  useLayout.getState().focusView('search')
  useLayout.getState().takeFocus(2)
  useLayout.getState().takeFocus(1)
  expect(pendingFocusRequest(useLayout.getState())).toBe(0)
  expect(useLayout.getState().focusTaken).toBe(2)
})
