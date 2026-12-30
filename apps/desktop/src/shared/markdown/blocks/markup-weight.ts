/**
 * The limits of MathML. A browser lays out the parts of a fraction more than
 * once, so its time doubles with each fraction inside another one, and a deep
 * tree can end the page.
 */
export const MARKUP_LIMITS = { weight: 5_000, depth: 60 }

/**
 * The work of the layout of a MathML text: each element counts one, and two
 * times more for each fraction around it.
 *
 * @returns The weight, or undefined for a tree that is too deep.
 */
export function markupWeight(markup: string): number | undefined {
  let depth = 0
  let fractions = 0
  let weight = 0
  for (const [, close, name, empty] of markup.matchAll(
    /<(\/?)([a-z]+)[^<>]*?(\/?)>/g,
  )) {
    const fraction = name === 'mfrac'
    if (close) {
      depth -= 1
      if (fraction) fractions -= 1
      continue
    }
    weight += 2 ** fractions
    if (empty) continue
    depth += 1
    if (fraction) fractions += 1
    if (depth > MARKUP_LIMITS.depth) return undefined
  }
  return weight
}
