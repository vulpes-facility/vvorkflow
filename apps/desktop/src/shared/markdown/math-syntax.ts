import type { Data, Processor } from 'unified'
import type {} from 'remark-parse'

type Item<List> = List extends readonly (infer One)[] ? One : never
type Single<List> = Exclude<Item<NonNullable<List>>, readonly unknown[]>
type Syntax = Single<Data['micromarkExtensions']>
type TreeSyntax = Single<Data['fromMarkdownExtensions']>
type Construct = Single<NonNullable<Syntax['text']>[number]>
type Tokenize = Construct['tokenize']
type State = ReturnType<Tokenize>
type Code = Parameters<State>[0]
type TokenName = Parameters<Parameters<Tokenize>[0]['enter']>[0]

const dollar = 36
const backslash = 92
const backtick = 96
const isEol = (code: Code) => code !== null && code < -2
const isSpace = (code: Code) => code === 32 || code === -1 || code === -2
const isWord = (code: Code) =>
  code !== null && /[A-Za-z0-9_]/.test(String.fromCharCode(Math.max(code, 0)))

// The parser names its tokens by text, and its types know only its own names.
const formula = 'formula' as TokenName
const formulaMark = 'formulaMark' as TokenName
const formulaData = 'formulaData' as TokenName

/** Two dollar signs, which end a formula that starts with two. */
const twoDollars: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const first: State = (code) => {
      effects.enter(formulaMark)
      effects.consume(code)
      return second
    }
    const second: State = (code) => {
      if (code !== dollar) return nok(code)
      effects.consume(code)
      effects.exit(formulaMark)
      return ok
    }
    return first
  },
}

/** The end of a paragraph, after the spaces of its last line. */
const paragraphEnd: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const end: State = (code) => {
      if (code === null) return ok(code)
      if (!isSpace(code)) return nok(code)
      effects.enter(formulaData)
      effects.consume(code)
      effects.exit(formulaData)
      return end
    }
    return end
  },
}

/**
 * Reads a formula by the rules of GitHub, so that a price and a shell
 * variable stay text:
 *
 * - `$x$` and `$$x$$` start at the start of a line, or after a space or `(`,
 *   and end before no letter, digit or underscore. Their text touches the
 *   marks and has one line.
 * - `` $`x`$ `` is the same with a text that can start or end with a space.
 * - A `$$` formula that is a whole paragraph can have more lines, and spaces
 *   between its marks and its text.
 */
const math: Construct = {
  name: 'math',
  previous: (code) => code === null || code < 0 || code === 32 || code === 40,
  tokenize(effects, ok, nok) {
    const startsParagraph = this.previous === null
    let marks = 0
    let quoted = false
    /** Whether only a whole paragraph can have this text. */
    let loose = false
    let empty = true
    let last: Code = null

    const open: State = (code) => {
      if (code === dollar && marks < 2) {
        marks += 1
        effects.consume(code)
        return open
      }
      if (code === backtick && marks === 1) {
        quoted = true
        effects.consume(code)
        effects.exit(formulaMark)
        return text
      }
      effects.exit(formulaMark)
      if (isSpace(code) || isEol(code)) loose = true
      return text(code)
    }
    /** The text of the formula, between its parts. */
    const text: State = (code) => {
      if (code === null) return nok(code)
      if (loose && (marks === 1 || !startsParagraph)) return nok(code)
      if (isEol(code)) {
        loose = true
        effects.enter('lineEnding')
        effects.consume(code)
        effects.exit('lineEnding')
        last = code
        return marks === 2 ? text : nok
      }
      if (code === (quoted ? backtick : dollar)) {
        if (empty) return nok(code)
        // A formula of two marks can have one dollar sign, as in `\text{$x$}`.
        return marks === 2
          ? effects.check(twoDollars, close, startData)(code)
          : close(code)
      }
      return startData(code)
    }
    const startData: State = (code) => {
      effects.enter(formulaData)
      return consumeData(code)
    }
    const consumeData: State = (code) => {
      effects.consume(code)
      if (!isSpace(code)) empty = false
      last = code
      return code === backslash ? escaped : data
    }
    const data: State = (code) => {
      if (
        code !== null &&
        !isEol(code) &&
        code !== (quoted ? backtick : dollar)
      )
        return consumeData(code)
      effects.exit(formulaData)
      return text(code)
    }
    /** The character after a backslash is never a mark, as in `\$`. */
    const escaped: State = (code) =>
      code === null || isEol(code) || quoted ? data(code) : consumeEscaped(code)
    const consumeEscaped: State = (code) => {
      effects.consume(code)
      last = code
      return data
    }
    const close: State = (code) => {
      if (!quoted && isSpace(last)) {
        loose = true
        if (marks === 1 || !startsParagraph) return nok(code)
      }
      effects.enter(formulaMark)
      effects.consume(code)
      return marks === 2 || quoted ? closeSecond : end
    }
    const closeSecond: State = (code) => {
      if (code !== dollar) return nok(code)
      effects.consume(code)
      return end
    }
    const end: State = (code) => {
      if (code === dollar || isWord(code)) return nok(code)
      effects.exit(formulaMark)
      effects.exit(formula)
      return loose ? effects.check(paragraphEnd, ok, nok)(code) : ok(code)
    }
    return (code) => {
      effects.enter(formula)
      effects.enter(formulaMark)
      return open(code)
    }
  },
}

/** A formula in the Markdown tree, which `remark-rehype` makes an element. */
interface FormulaNode {
  type: 'formula'
  children: []
  data: {
    hName: 'formula'
    hProperties: { display: 'block' | 'inline' }
    hChildren: { type: 'text'; value: string }[]
  }
}

/** Makes one element `formula` of the HTML tree from each formula. */
const tree: TreeSyntax = {
  enter: {
    [formula](token) {
      const block = this.sliceSerialize(token).startsWith('$$')
      const node: FormulaNode = {
        type: 'formula',
        children: [],
        data: {
          hName: 'formula',
          hProperties: { display: block ? 'block' : 'inline' },
          hChildren: [],
        },
      }
      // The types know only the nodes of plain Markdown.
      this.enter(node as never, token)
      this.buffer()
    },
  },
  exit: {
    [formulaData](token) {
      this.config.enter.data?.call(this, token)
      this.config.exit.data?.call(this, token)
    },
    [formula](token) {
      const value = this.resume().trim()
      const node = this.stack.at(-1) as unknown as FormulaNode
      node.data.hChildren = [{ type: 'text', value }]
      this.exit(token)
    },
  },
}

/**
 * A remark plugin for the formulas in a text, as the element `formula` of the
 * HTML tree with the TeX source as its text. Its `display` is `block` for a
 * formula between two pairs of dollar signs, and else `inline`.
 */
export function mathSyntax(this: Processor) {
  const data = this.data()
  const text = { [dollar]: math }
  ;(data.micromarkExtensions ??= []).push({ text })
  ;(data.fromMarkdownExtensions ??= []).push(tree)
}
