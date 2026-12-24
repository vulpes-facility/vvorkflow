/**
 * The zoom of the workbench (docs/architecture/workbench.md, "Zoom", and
 * docs/architecture/terminals.md, "Zoom"): a zoom command changes the font
 * size of the terminal with the focus, as the standard terminal of each
 * system does, and in another place the zoom of the windows, as VS Code does.
 */

/** A step of a zoom command: in, out, or back to the default. */
export type ZoomStep = 1 | -1 | 0

/** The font sizes of a zoomed terminal, in CSS pixels. */
export const TERMINAL_FONT_SIZES = { min: 8, max: 48 } as const

/** The zoom levels of the windows; each level is 1.2 times the level below. */
export const WINDOW_ZOOM_LEVELS = { min: -4, max: 5 } as const

/** The event that asks a terminal for a zoom step, with the step as detail. */
export const zoomEvent = 'vvorkflow:zoom'

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

/**
 * The font size of a terminal with a zoom of `delta` steps of one pixel
 * from `base`, the font size of the settings.
 */
export function zoomedFontSize(base: number, delta: number): number {
  if (delta === 0) return base
  const { min, max } = TERMINAL_FONT_SIZES
  return clamp(base + delta, min, max)
}

/**
 * The zoom of a terminal after `step` from `delta`: one pixel in or out,
 * within the sizes of a zoomed terminal, or back to the setting.
 */
export function zoomTerminal(base: number, delta: number, step: ZoomStep) {
  if (step === 0) return 0
  return zoomedFontSize(base, delta + step) - base
}

/** The zoom level of the windows after `step` from `level`. */
export function zoomWindow(level: number, step: ZoomStep): number {
  if (step === 0) return 0
  const { min, max } = WINDOW_ZOOM_LEVELS
  return clamp(level + step, min, max)
}

/** The zoom factor of a level of the windows. */
export const windowZoomFactor = (level: number) => 1.2 ** level

/** A level of the windows as the status bar shows it, such as `120%`. */
export const windowZoomLabel = (level: number) =>
  `${Math.round(100 * windowZoomFactor(level))}%`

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

/**
 * The zoom step of a wheel event with Ctrl on a terminal: one step for each
 * event, as Windows Terminal takes, and none for a touchpad pinch.
 */
export function wheelStep(wheel: ZoomWheel) {
  const zoom = wheelZoom(wheel)
  return zoom && 'step' in zoom ? zoom.step : undefined
}
