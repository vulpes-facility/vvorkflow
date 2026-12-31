/**
 * The zoom of the workbench (docs/architecture/workbench.md, "Zoom", and
 * docs/architecture/terminals.md, "Zoom"): a zoom command changes the font
 * size of the terminal with the focus, as the standard terminal of each
 * system does, and in another place the zoom of the windows, as VS Code does.
 * The font size of a terminal has its own model in `@/shared/text-size`.
 */
import { wheelZoom, type ZoomWheel } from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'

/** The zoom levels of the windows; each level is 1.2 times the level below. */
const WINDOW_ZOOM_LEVELS = { min: -4, max: 5 } as const

/** The event that asks a terminal for a zoom step, with the step as detail. */
export const zoomEvent = 'vvorkflow:zoom'

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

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

/**
 * The zoom step of a wheel event with Ctrl on a terminal: one step for each
 * event, as Windows Terminal takes, and none for a touchpad pinch.
 */
export function wheelStep(wheel: ZoomWheel) {
  const zoom = wheelZoom(wheel)
  return zoom && 'step' in zoom ? zoom.step : undefined
}
