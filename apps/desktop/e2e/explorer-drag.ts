import type { Locator, Page } from '@playwright/test'

/**
 * Presses the mouse on `from` and moves it to a point of `to`, with `keys`
 * held after the press: Control before a press opens the menu on macOS.
 */
export async function hold(
  page: Page,
  from: Locator,
  to: Locator,
  { keys = [], at }: { keys?: string[]; at?: (box: Box) => Point } = {},
) {
  // A dialog that closes can still take the press until it is gone.
  await from.hover({ trial: true })
  const source = (await from.boundingBox())!
  await page.mouse.move(source.x + 20, source.y + source.height / 2)
  await page.mouse.down()
  for (const key of keys) await page.keyboard.down(key)
  const box = (await to.boundingBox())!
  const point = at?.(box) ?? {
    x: box.x + Math.min(40, box.width / 2),
    y: box.y + box.height / 2,
  }
  await page.mouse.move(point.x, point.y, { steps: 8 })
  return point
}

/**
 * Drags `from` to a point of `to` with the mouse, with `keys` held, and
 * rests there for `rest` ms before the drop.
 */
export async function drag(
  page: Page,
  from: Locator,
  to: Locator,
  {
    keys = [],
    rest = 0,
    at,
  }: { keys?: string[]; rest?: number; at?: (box: Box) => Point } = {},
) {
  await hold(page, from, to, { keys, at })
  if (rest) await page.waitForTimeout(rest)
  await page.mouse.up()
  for (const key of keys) await page.keyboard.up(key)
}
type Box = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }

/** Stay inside the target row on the chosen side of its midpoint. */
export const rowEdge =
  (side: 'before' | 'after') =>
  ({ x, y, width, height }: Box) => ({
    x: x + width * 0.65,
    y: y + (side === 'before' ? 4 : height - 4),
  })
