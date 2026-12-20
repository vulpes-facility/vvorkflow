import { layerAttributes } from '../../model/command-input'

/** The listeners of the layers of the window, which one observer serves. */
const listeners = new Set<() => void>()
let observer: MutationObserver | undefined
let frame = 0

function changed() {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    for (const listener of listeners) listener()
  })
}

/**
 * Calls `listener` at most once a frame after the page of the window
 * changes: a child, or an attribute that the selector of the layers reads,
 * as when a dialog, a menu or the drawer opens or closes. One observer
 * serves each browser tab that shows.
 *
 * @returns The end of the watch.
 */
export function watchLayers(listener: () => void): () => void {
  listeners.add(listener)
  if (!observer) {
    observer = new MutationObserver(changed)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: layerAttributes,
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    observer?.disconnect()
    observer = undefined
    cancelAnimationFrame(frame)
    frame = 0
  }
}
