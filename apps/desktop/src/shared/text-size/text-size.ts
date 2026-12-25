import { readPixelToken } from '@/shared/lib'

/**
 * The text size of a view and its zoom (docs/architecture/terminals.md,
 * "Zoom"), which the terminals of the desktop and the terminals and the text
 * views of Android share: each step changes the font size by one pixel,
 * within the same sizes.
 */

/** A step of a zoom command: in, out, or back to the default. */
export type ZoomStep = 1 | -1 | 0

/** The font sizes of a zoomed view, in CSS pixels. */
export const TEXT_SIZES = { min: 8, max: 48 } as const

/** The font size of a terminal with no setting: the token of the theme. */
export const defaultTerminalFontSize = () =>
  readPixelToken('--vv-terminal-font-size', 13)

/**
 * The font size of a view with a zoom of `steps` of one pixel from `base`,
 * its font size with no zoom.
 */
export function textSize(base: number, steps: number): number {
  if (steps === 0) return base
  const { min, max } = TEXT_SIZES
  return Math.min(max, Math.max(min, base + steps))
}

/**
 * The zoom of a view after `step` from `steps`: one pixel in or out, within
 * the sizes of a zoomed view, or back to `base`.
 */
export function zoomText(base: number, steps: number, step: ZoomStep) {
  if (step === 0) return 0
  return textSize(base, steps + step) - base
}
