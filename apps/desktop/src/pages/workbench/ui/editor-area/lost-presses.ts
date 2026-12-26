/**
 * Ends each press in `area` whose release the page did not get
 * (`docs/architecture/workbench.md`, "Tabs", rule 6). Dockview ends a press
 * on a tab, and the drag that it can start, only at a `pointerup` or a
 * `pointercancel` of the same pointer on the window. Without one, the drag
 * of the next move of the pointer, with no button down, stays, and with it
 * the shield of dockview that turns off the selection of the page. So a move
 * with no button down, a blur of the window or Escape sends a `pointercancel`
 * of each such pointer to the window, which ends the press and the drag
 * through the cancel of dockview itself.
 *
 * @returns Nothing; `signal` removes the listeners.
 */
export function endLostPresses(area: HTMLElement, signal: AbortSignal) {
  const view = area.ownerDocument.defaultView
  if (!view) return
  const held = new Set<number>()
  const options = { capture: true, signal }
  area.addEventListener(
    'pointerdown',
    (event) => {
      if (event.isTrusted) held.add(event.pointerId)
    },
    options,
  )
  // At the end of the way of the event, where dockview listens: a release
  // that stopped on its way did not end the press there either.
  const release = (event: PointerEvent) => void held.delete(event.pointerId)
  view.addEventListener('pointerup', release, { signal })
  view.addEventListener('pointercancel', release, { signal })
  const target: Window = view
  function cancel() {
    for (const pointerId of [...held]) {
      held.delete(pointerId)
      target.dispatchEvent(
        new PointerEvent('pointercancel', { pointerId, bubbles: true }),
      )
    }
  }
  // Before the listeners of dockview, so that a move with no button down
  // never starts a drag.
  view.addEventListener(
    'pointermove',
    (event) => {
      if (event.buttons === 0 && held.has(event.pointerId)) cancel()
    },
    options,
  )
  view.addEventListener('blur', cancel, { signal })
  view.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') cancel()
    },
    options,
  )
}
