/**
 * The zoom of the workbench (docs/architecture/terminals.md, "Zoom"): a zoom
 * command changes the font size of the terminal with the focus, as the
 * standard terminal of each system does, and of no other terminal.
 */

/** A step of a zoom command: in, out, or back to the setting. */
export type ZoomStep = 1 | -1 | 0

/** The font sizes of a zoomed terminal, in CSS pixels. */
export const TERMINAL_FONT_SIZES = { min: 8, max: 48 } as const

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

/**
 * The step of a wheel event with Ctrl on a terminal, as Windows Terminal
 * zooms: one step for each notch of a mouse wheel. A touchpad gives a
 * fraction of a notch, which makes no step.
 */
export function wheelStep(deltaY: number): 1 | -1 | undefined {
  if (!Number.isInteger(deltaY) || deltaY === 0) return
  return deltaY < 0 ? 1 : -1
}
