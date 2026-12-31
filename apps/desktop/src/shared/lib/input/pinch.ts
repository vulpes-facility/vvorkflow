/** A point of the window, in its coordinates. */
interface Point {
  x: number
  y: number
}

/**
 * Tells the pinch of two fingers on `element`. From the second finger until
 * the last one lifts, no other listener gets a move of the fingers, and the
 * browser does not scroll for them. The fingers that touch and lift still
 * reach the other listeners.
 *
 * @param change Gets the distance of the fingers divided by the distance at
 *   the start, and the point between them. True starts again from the
 *   distance of now.
 */
export function listenToPinch(
  element: HTMLElement,
  change: (scale: number, center: Point) => boolean,
  signal: AbortSignal,
) {
  let pinching = false
  let from = 0
  const fingers = (event: TouchEvent) =>
    Array.from(event.touches).filter((touch) =>
      element.contains(touch.target as Node),
    )
  const apart = ([first, second]: Touch[]) =>
    Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)
  // A finger that touches or lifts starts the count again from the two
  // fingers that then touch.
  const count = (event: TouchEvent) => {
    const touches = fingers(event)
    if (touches.length >= 2) {
      pinching = true
      from = apart(touches)
    } else if (touches.length === 0) pinching = false
  }
  const listen = (
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    listener: (event: TouchEvent) => void,
  ) =>
    element.addEventListener(type, listener, {
      capture: true,
      passive: false,
      signal,
    })
  listen('touchstart', count)
  listen('touchend', count)
  listen('touchcancel', count)
  listen('touchmove', (event) => {
    if (!pinching) return
    event.stopPropagation()
    if (event.cancelable) event.preventDefault()
    const touches = fingers(event)
    if (touches.length < 2) return
    const to = apart(touches)
    if (!(from > 0 && to > 0)) return
    const [first, second] = touches
    const center = {
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
    }
    if (change(to / from, center)) from = to
  })
}
