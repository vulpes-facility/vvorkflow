/** The parts of a wheel event that the wheel zoom of a terminal reads. */
export interface ZoomWheel {
  deltaY: number
  /** Pixels (0), lines (1) or pages (2). */
  deltaMode?: number
  /** The legacy attribute of Chromium and WebKit, from the wheel ticks. */
  wheelDeltaY?: number
}

/**
 * The part of `wheelDeltaY` under which `deltaY` is a touchpad pinch: a
 * notch scrolls at least one line of 100/3 pixels for 120 of `wheelDeltaY`,
 * and a pinch update scales the page by less than 1.27.
 */
const PINCH = 0.2

/** The zoom of a wheel event: a step for a notch, or the scale of a pinch. */
export type WheelZoom = { step: 1 | -1 } | { scale: number }

/**
 * The zoom of a wheel event with a zoom key: one step for each event, and
 * for a touchpad pinch its own scale. In Chromium, a pinch update also has a
 * wheel tick, with a `deltaY` of 100 × ln(scale) for the 120 of a tick, and a
 * notch scrolls the lines of the system, 100/3 pixels each, for the same 120.
 * Both are divided by the zoom of the page, so their ratio does not change
 * with it (docs/architecture/terminals.md, "Zoom"). A delta in pages, as
 * Windows gives for a scroll of one screen at a time, is a notch too.
 */
export function wheelZoom({
  deltaY,
  deltaMode = 0,
  wheelDeltaY = 0,
}: ZoomWheel): WheelZoom | undefined {
  if (deltaY === 0) return
  if (deltaMode === 0 && Math.abs(deltaY) < PINCH * Math.abs(wheelDeltaY))
    return { scale: Math.exp((-1.2 * deltaY) / Math.abs(wheelDeltaY)) }
  return { step: deltaY < 0 ? 1 : -1 }
}
