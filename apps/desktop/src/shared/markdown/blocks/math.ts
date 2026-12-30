// The formulas in the block worker. Only the worker loads this module, so the
// library never runs in the window.
import katex from 'katex'
import type { BlockAnswer, BlockJob } from './block-renderer'
import { MARKUP_LIMITS, markupWeight } from './markup-weight'

/** The largest source of a formula, in characters. */
const sourceLimit = 5_000

/**
 * Renders a formula as MathML text. The library follows no link and loads
 * nothing (`trust: false`), and a macro cannot grow without a limit.
 */
export function renderMath({ source, display }: BlockJob): BlockAnswer {
  const limit = (message: string): BlockAnswer => ({
    kind: 'problem',
    reason: 'limit',
    message,
  })
  if (source.length > sourceLimit)
    return limit(`The formula has more than ${sourceLimit} characters.`)
  let markup: string
  try {
    markup = katex.renderToString(source, {
      output: 'mathml',
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 300,
      maxSize: 20,
    })
  } catch (error) {
    return {
      kind: 'problem',
      reason: 'source',
      message: errorOf(error),
    }
  }
  const weight = markupWeight(markup)
  return weight === undefined || weight > MARKUP_LIMITS.weight
    ? limit('The formula has too many parts.')
    : { kind: 'mathml', markup, weight }
}

/** The message of the library, with no mark under each letter of the place. */
function errorOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message
    .replace(/^KaTeX parse error: /, '')
    .replaceAll('\u0332', '')
    .slice(0, 300)
}
