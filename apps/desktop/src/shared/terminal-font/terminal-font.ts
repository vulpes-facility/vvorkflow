import { readPixelToken } from '@/shared/lib'

/**
 * The font size of a terminal and its zoom (docs/architecture/terminals.md,
 * "Zoom"), which the terminals of the desktop and of Android share: each
 * step changes the font size by one pixel, within the same sizes.
 */

/** A step of a zoom command: in, out, or back to the default. */
export type ZoomStep = 1 | -1 | 0

/** The font sizes of a zoomed terminal, in CSS pixels. */
export const TERMINAL_FONT_SIZES = { min: 8, max: 48 } as const

/** The font size of a terminal with no setting: the token of the theme. */
export const defaultTerminalFontSize = () =>
  readPixelToken('--vv-terminal-font-size', 13)

/**
 * The font size of a terminal with a zoom of `delta` steps of one pixel
 * from `base`, the font size of the settings.
 */
export function zoomedFontSize(base: number, delta: number): number {
  if (delta === 0) return base
  const { min, max } = TERMINAL_FONT_SIZES
  return Math.min(max, Math.max(min, base + delta))
}

/**
 * The zoom of a terminal after `step` from `delta`: one pixel in or out,
 * within the sizes of a zoomed terminal, or back to the setting.
 */
export function zoomTerminal(base: number, delta: number, step: ZoomStep) {
  if (step === 0) return 0
  return zoomedFontSize(base, delta + step) - base
}
