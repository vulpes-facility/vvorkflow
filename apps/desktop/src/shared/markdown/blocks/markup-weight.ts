/**
 * The limits of MathML. A browser lays out the parts of a fraction more than
 * once, so its time doubles with each fraction inside another one. WebKit
 * takes away a row in a time that grows with the square of its parts. A deep
 * tree can end the page.
 */
export const MARKUP_LIMITS = { weight: 5_000, row: 500, depth: 40 }

/**
 * The work of the layout of a MathML text: each element counts one, and two
 * times more for each fraction around it.
 *
 * @returns The weight, or undefined for a tree outside the limits.
 */
export function markupWeight(markup: string): number | undefined {
  /** The number of the parts of each open element. */
  const open: number[] = [0]
  let fractions = 0
  let weight = 0
  for (const [, close, name, empty] of markup.matchAll(
    /<(\/?)([a-z]+)[^<>]*?(\/?)>/g,
  )) {
    const fraction = name === 'mfrac'
    if (close) {
      open.pop()
      if (fraction) fractions -= 1
      continue
    }
    weight += 2 ** fractions
    const parts = (open.pop() ?? 0) + 1
    if (weight > MARKUP_LIMITS.weight || parts > MARKUP_LIMITS.row)
      return undefined
    open.push(parts)
    if (empty) continue
    open.push(0)
    if (fraction) fractions += 1
    if (open.length - 1 > MARKUP_LIMITS.depth) return undefined
  }
  return weight
}
