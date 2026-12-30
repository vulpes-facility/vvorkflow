// The formulas in the block worker. Only the worker loads this module, so the
// library never runs in the window.
import katex from 'katex'
import type { BlockAnswer, BlockJob } from './block-renderer'
import { markupWeight } from './markup-weight'

/** The largest source of a formula, in characters. */
const sourceLimit = 5_000
/** The most macros that one formula expands, of the source or the library. */
const expansionLimit = 300
/** The longest text of a macro of the source, in tokens of TeX. */
const macroLimit = 300

/** A formula outside a limit, with the reason for the user. */
class LimitError extends Error {}

/** A macro of the source, as the library keeps it: its tokens, last to first. */
interface Macro {
  tokens: { text: string }[]
}

/**
 * Refuses a macro that can grow without a limit. The library limits only the
 * number of the expansions. So the text of a macro has a limit, and it takes
 * each parameter one time at most, because an expansion that repeats its
 * parameter doubles the text each time.
 */
function checkMacro(name: string, { tokens }: Macro) {
  if (tokens.length > macroLimit)
    throw new LimitError(`The macro ${name} has too many parts.`)
  const used = new Set<string>()
  for (let at = tokens.length - 1; at > 0; at -= 1) {
    if (tokens[at]?.text !== '#') continue
    at -= 1
    const parameter = tokens[at]?.text ?? ''
    // `##` is a `#` of a macro that this one defines.
    if (parameter === '#') continue
    if (used.has(parameter))
      throw new LimitError(
        `The macro ${name} uses the parameter #${parameter} more than one time.`,
      )
    used.add(parameter)
  }
}

/** The macros of one formula, where the library puts each definition. */
const macros = () =>
  new Proxy<Record<string, object>>(
    {},
    {
      set(target, name, macro: string | Macro | (() => unknown)) {
        // `\let` gives a name to a macro of the library too, which is a text
        // or a function.
        if (typeof macro === 'object') checkMacro(String(name), macro)
        return Reflect.set(target, name, macro)
      },
    },
  )

/**
 * Renders a formula as MathML text. The library follows no link and loads
 * nothing (`trust: false`).
 */
export function renderMath({ source, display }: BlockJob): BlockAnswer {
  try {
    if (source.length > sourceLimit)
      throw new LimitError(
        `The formula has more than ${sourceLimit} characters.`,
      )
    const markup = katex.renderToString(source, {
      output: 'mathml',
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      macros: macros(),
      maxExpand: expansionLimit,
      maxSize: 20,
    })
    const weight = markupWeight(markup)
    if (weight === undefined) throw new RangeError()
    return { kind: 'mathml', markup, weight }
  } catch (error) {
    if (error instanceof katex.ParseError)
      return { kind: 'problem', reason: 'source', message: errorOf(error) }
    // A tree that is too deep for the stack ends in an error of the engine.
    const message =
      error instanceof LimitError
        ? error.message
        : 'The formula has too many parts.'
    return { kind: 'problem', reason: 'limit', message }
  }
}

/** The message of the library, with no mark under each letter of the place. */
const errorOf = ({ message }: Error) =>
  message
    .replace(/^KaTeX parse error: /, '')
    .replaceAll('\u0332', '')
    .slice(0, 300)
