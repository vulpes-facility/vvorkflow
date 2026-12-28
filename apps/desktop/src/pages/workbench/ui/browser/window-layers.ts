import { createEmitter } from '@/shared/lib'
import { layerAttributes, openLayers } from '../../model/command-input'

/** The listeners of the layers of the window, which one observer serves. */
const listeners = createEmitter()
let observer: MutationObserver | undefined
let frame = 0

function changed() {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    listeners.emit()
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
function watchLayers(listener: () => void): () => void {
  const unsubscribe = listeners.subscribe(listener)
  if (!observer) {
    observer = new MutationObserver(changed)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: layerAttributes,
    })
  }
  return () => {
    unsubscribe()
    if (listeners.size() > 0) return
    observer?.disconnect()
    observer = undefined
    cancelAnimationFrame(frame)
    frame = 0
  }
}

/** Whether two boxes share an area: boxes that only touch do not. */
function overlap(a: DOMRectReadOnly, b: DOMRectReadOnly) {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  )
}

/** The cover of an area of the window by its layers. */
export interface Cover {
  /** Whether an open layer covers the area: its box overlaps the box of the area. */
  covered: () => boolean
  stop: () => void
}

/**
 * Watches the layers of the window over `area`. `listener` hears each change
 * that can change the cover: a layer that opens or closes, and a layer that
 * moves into or out of the area, as a popup does when it gets its place and
 * while it grows in its animation. A layer at the side of the area, such as
 * the tooltip of the activity bar, leaves it free.
 */
export function watchCover(area: Element, listener: () => void): Cover {
  const unwatch = watchLayers(listener)
  let watched: Element[] = []
  let place = ''
  let moves: IntersectionObserver | undefined
  return {
    covered() {
      const box = area.getBoundingClientRect()
      const layers = openLayers()
      const at = [box.x, box.y, box.width, box.height].join()
      // The root of the observer is the area: the viewport with negative
      // margins down to the box of the area.
      if (
        at !== place ||
        layers.length !== watched.length ||
        layers.some((layer, index) => layer !== watched[index])
      ) {
        moves?.disconnect()
        const { clientWidth, clientHeight } = document.documentElement
        const margin = [
          box.top,
          clientWidth - box.right,
          clientHeight - box.bottom,
          box.left,
        ]
          .map((side) => `${-side}px`)
          .join(' ')
        moves = layers.length
          ? new IntersectionObserver(listener, { rootMargin: margin })
          : undefined
        for (const layer of layers) moves?.observe(layer)
        watched = layers
        place = at
      }
      return layers.some((layer) => overlap(layer.getBoundingClientRect(), box))
    },
    stop() {
      unwatch()
      moves?.disconnect()
    },
  }
}
