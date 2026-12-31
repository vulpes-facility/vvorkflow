// The formulas in the block worker. Only the worker loads this module, so the
// library never runs in the window.
import katex from 'katex'
import type { BlockAnswer, JobFor } from './block-renderer'
import { markupWeight } from './markup-weight'

/** The largest source of a formula, in characters. */
const sourceLimit = 5_000
/** The most macros of the library that a formula with no own macro expands. */
const libraryLimit = 5_000
/**
 * The most macros, also of the library, that a formula with an own macro
 * expands: each one can give as much text as `macroLimit`.
 */
const ownLimit = 300
/** The longest text of a macro of the source, in tokens of TeX. */
const macroLimit = 150

/** A formula outside a limit, with the reason for the user. */
class LimitError extends Error {}

/** The source defines a macro, so its formula has the lower limit. */
class OwnMacroError extends Error {}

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

/** `\let` gives a name to a macro of the library too: a text or a function. */
type Definition = string | Macro | (() => unknown)

/** A control word with an `@`, where the library keeps marks such as a tag. */
const mark = /\\[A-Za-z]*@/

/**
 * Whether the library stores a macro for itself: a mark, or the end of a row
 * inside a table. The set macros such as `\Set` also store one, for `|`, and
 * count as macros of the source, because each one inside another one takes
 * much more time.
 */
const ofLibrary = (name: string, macro: Definition) =>
  mark.test(name) || (name === '\\cr' && macro === '\\\\\\relax')

/**
 * The macros of one formula, where the library puts each definition, of each
 * command that defines one.
 *
 * @param defined Called with the first macro of the source.
 */
const macros = (defined: () => void) =>
  new Proxy<Record<string, object>>(
    {},
    {
      set(target, key, macro: Definition) {
        const name = String(key)
        if (!ofLibrary(name, macro)) defined()
        if (typeof macro === 'object') checkMacro(name, macro)
        return Reflect.set(target, key, macro)
      },
    },
  )

/**
 * The MathML text of a formula. The library follows no link and loads nothing
 * (`trust: false`).
 */
function markupOf(
  { source, display }: JobFor<'math'>,
  limit: number,
  defined: () => void,
): string {
  try {
    return katex.renderToString(source, {
      output: 'mathml',
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      macros: macros(defined),
      maxExpand: limit,
      maxSize: 20,
    })
  } catch (error) {
    if (
      !(error instanceof katex.ParseError) ||
      !error.message.includes('Too many expansions')
    )
      throw error
    throw new LimitError(
      limit === ownLimit
        ? 'The macros of the formula expand too many times. Look for a macro that uses itself, or use fewer macros.'
        : 'The formula has too many parts. Divide it into smaller formulas.',
    )
  }
}

/**
 * Renders a formula with the limit for the macros of the library. At the first
 * macro of the source, it starts again with the lower limit for all macros.
 */
function render(job: JobFor<'math'>): string {
  // A source that writes a name of the library could store a macro in it.
  if (!mark.test(job.source))
    try {
      return markupOf(job, libraryLimit, () => {
        throw new OwnMacroError()
      })
    } catch (error) {
      if (!(error instanceof OwnMacroError)) throw error
    }
  return markupOf(job, ownLimit, () => {})
}

/** Renders a formula as MathML text. */
export function renderMath(job: JobFor<'math'>): BlockAnswer {
  try {
    if (job.source.length > sourceLimit)
      throw new LimitError(
        `The formula has more than ${sourceLimit} characters.`,
      )
    const markup = render(job)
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
