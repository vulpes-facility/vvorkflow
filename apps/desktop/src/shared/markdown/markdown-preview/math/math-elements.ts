import { createElement, type CSSProperties, type ReactNode } from 'react'
import { MARKUP_LIMITS } from '../../blocks/markup-weight'
import './math.css'
import { mathLetters } from './math-letters'

type Check = (value: string) => string | undefined

/** The size of one unit in `em`, about. */
const units: Readonly<Record<string, number>> = {
  em: 1,
  ex: 0.45,
  pt: 0.1,
  px: 0.0625,
}
/** No part of a formula goes further from its place than this, in `em`. */
const farthest = 20

/** A length with a unit of the list, and not longer than the limit. */
const length: Check = (value) => {
  const [, number, unit] = /^([+-]?\d*\.?\d+)(em|ex|pt|px)?$/.exec(value) ?? []
  if (!number) return undefined
  if (!unit) return Number(number) === 0 ? '0' : undefined
  const most = farthest / units[unit]!
  return `${Math.min(most, Math.max(-most, Number(number)))}${unit}`
}
const flag: Check = (value) =>
  value === 'true' || value === 'false' ? value : undefined
const color: Check = (value) =>
  /^(#[\da-f]{3,8}|[a-z]{3,24})$/i.test(value) ? value : undefined
const level: Check = (value) => (/^[+-]?[0-3]$/.test(value) ? value : undefined)
const count: Check = (value) => (/^[1-9]\d?$/.test(value) ? value : undefined)

/**
 * The elements that a formula can have, each with the attributes that stay
 * and the check of their values. They are in MathML Core, which each browser
 * draws. A formula with another element does not show.
 */
const elements: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  mrow: {},
  mi: {},
  mn: {},
  mtext: {},
  mo: {
    fence: flag,
    separator: flag,
    stretchy: flag,
    symmetric: flag,
    largeop: flag,
    movablelimits: flag,
    lspace: length,
    rspace: length,
    minsize: length,
    maxsize: length,
  },
  mspace: { width: length, height: length, depth: length },
  mfrac: { linethickness: length },
  msqrt: {},
  mroot: {},
  msub: {},
  msup: {},
  msubsup: {},
  munder: { accentunder: flag },
  mover: { accent: flag },
  munderover: { accent: flag, accentunder: flag },
  mmultiscripts: {},
  mprescripts: {},
  mstyle: { displaystyle: flag, scriptlevel: level },
  mpadded: { width: length, height: length, depth: length, voffset: length },
  mphantom: {},
  mtable: {},
  mtr: {},
  mtd: { columnspan: count, rowspan: count },
}
/** The attributes that each element can have. */
const common: Readonly<Record<string, Check>> = {
  mathcolor: color,
  mathbackground: color,
  mathsize: length,
}

const line = '1px solid currentColor'
/** The lines of `menclose`, which MathML Core does not have, as styles. */
const notations: Readonly<Record<string, CSSProperties>> = {
  box: { border: line },
  top: { borderTop: line },
  bottom: { borderBottom: line },
  left: { borderLeft: line },
  right: { borderRight: line },
  actuarial: { borderTop: line, borderRight: line },
  phasorangle: { borderBottom: line },
}
const strikes: Readonly<Record<string, string>> = {
  updiagonalstrike: 'to bottom right',
  downdiagonalstrike: 'to bottom left',
  horizontalstrike: 'to bottom',
}

function enclosing(notation: string): CSSProperties {
  const names = notation.split(/\s+/)
  const style: CSSProperties = {}
  for (const name of names)
    if (Object.hasOwn(notations, name)) Object.assign(style, notations[name])
  if (Object.keys(style).length > 0) style.padding = '0.2em 0.25em'
  const images = names
    .filter((name) => Object.hasOwn(strikes, name))
    .map(
      (name) =>
        `linear-gradient(${strikes[name]}, transparent calc(50% - 0.6px), currentColor calc(50% - 0.6px), currentColor calc(50% + 0.6px), transparent calc(50% + 0.6px))`,
    )
  if (images.length > 0) style.backgroundImage = images.join(', ')
  return style
}

/** What a table says about its cells, which MathML Core gives to CSS. */
interface Table {
  rows: number
  align: string[]
  columnGaps: string[]
  rowGaps: string[]
  columnLines: string[]
  rowLines: string[]
}

const words = (element: Element, name: string) =>
  element.getAttribute(name)?.split(/\s+/).filter(Boolean) ?? []
/** The value of a place in a list, whose last value counts for the rest. */
const at = (list: string[], index: number) =>
  index < 0 ? undefined : (list[index] ?? list.at(-1))
const half = (gap: string | undefined) => {
  const value = gap && length(gap)
  return value ? `calc(${value} / 2)` : '0'
}

function cellStyle(table: Table, row: number, column: number, last: boolean) {
  const { align, columnGaps, rowGaps, columnLines, rowLines } = table
  const side = at(align, column)
  const style: CSSProperties = {
    textAlign: side === 'left' || side === 'right' ? side : 'center',
    paddingLeft: half(at(columnGaps, column - 1)),
    paddingRight: last ? '0' : half(at(columnGaps, column)),
    paddingTop: half(at(rowGaps, row - 1)),
    paddingBottom: row === table.rows - 1 ? '0' : half(at(rowGaps, row)),
  }
  const drawn = (kind: string | undefined) =>
    kind === 'solid' || kind === 'dashed'
      ? `1px ${kind} currentColor`
      : undefined
  if (!last) style.borderRight = drawn(at(columnLines, column))
  if (row < table.rows - 1) style.borderBottom = drawn(at(rowLines, row))
  return style
}

/** Thrown for a formula that has something outside the lists. */
class Refused extends Error {}

const childrenOf = (element: Element) => [...element.children]

function attributesOf(
  element: Element,
  checks: Readonly<Record<string, Check>>,
) {
  const kept: Record<string, string> = {}
  for (const { name, value } of element.attributes) {
    const check = Object.hasOwn(checks, name) ? checks[name] : undefined
    const checked = check?.(value)
    if (checked !== undefined) kept[name] = checked
  }
  return kept
}

/** Adds the space that `\fbox` asks for with `+6pt`, on both sides. */
function padding(element: Element): CSSProperties | undefined {
  const extra = (name: string) => {
    const value = element.getAttribute(name)
    return value?.startsWith('+') ? half(value.slice(1)) : '0'
  }
  const [width, height] = [extra('width'), extra('height')]
  return width === '0' && height === '0'
    ? undefined
    : { padding: `${height} ${width}` }
}

/** A part that stands beside or around its place, as in `\mathllap`. */
const shifts: Readonly<Record<string, string>> = {
  '-1width': 'translateX(-100%)',
  '-0.5width': 'translateX(-50%)',
}

function toReact(
  element: Element,
  key: number,
  depth: number,
  style?: CSSProperties,
): ReactNode {
  const name = element.localName
  if (depth > MARKUP_LIMITS.depth) throw new Refused('depth')
  const inner = (styleOf?: (child: Element, index: number) => CSSProperties) =>
    childrenOf(element).map((child, index) =>
      toReact(child, index, depth + 1, styleOf?.(child, index)),
    )
  const attributes = (checks: Readonly<Record<string, Check>>) => ({
    key,
    style,
    ...attributesOf(element, common),
    ...attributesOf(element, checks),
  })

  // The source of the formula, which is the name of the formula already.
  if (name === 'annotation') return null
  if (name === 'semantics') return createElement('mrow', { key }, ...inner())
  if (name === 'menclose')
    return createElement(
      'mrow',
      { key, style: enclosing(element.getAttribute('notation') ?? '') },
      ...inner(),
    )
  const checks = Object.hasOwn(elements, name) ? elements[name] : undefined
  if (!checks) throw new Refused(name)
  if (['mi', 'mn', 'mo', 'mtext'].includes(name)) {
    if (element.children.length > 0) throw new Refused('text')
    const variant = element.getAttribute('mathvariant') ?? ''
    return createElement(
      name,
      {
        ...attributes(checks),
        ...(variant === 'normal' && name === 'mi'
          ? { mathvariant: 'normal' }
          : undefined),
      },
      mathLetters(element.textContent ?? '', variant),
    )
  }
  if (name === 'mpadded') {
    const space = padding(element)
    if (space)
      return createElement(
        'mrow',
        { ...attributes({}), style: space },
        ...inner(),
      )
    const shift = shifts[element.getAttribute('lspace') ?? '']
    return createElement(
      name,
      attributes(checks),
      ...(shift
        ? [
            createElement(
              'mrow',
              { key: 0, style: { transform: shift } },
              ...inner(),
            ),
          ]
        : inner()),
    )
  }
  if (name === 'mtable') {
    const rows = childrenOf(element)
    const table: Table = {
      rows: rows.length,
      align: words(element, 'columnalign'),
      columnGaps: words(element, 'columnspacing'),
      rowGaps: words(element, 'rowspacing'),
      columnLines: words(element, 'columnlines'),
      rowLines: words(element, 'rowlines'),
    }
    // A formula with a number (`\tag`) takes the width of its line.
    const wide = element.getAttribute('width') === '100%'
    return createElement(
      name,
      { ...attributes(checks), style: wide ? { width: '100%' } : style },
      ...rows.map((row, index) => {
        if (row.localName !== 'mtr') throw new Refused(row.localName)
        const cells = childrenOf(row)
        return createElement(
          'mtr',
          { key: index },
          ...cells.map((cell, column) => {
            const own = cellStyle(
              table,
              index,
              column,
              column === cells.length - 1,
            )
            if (cell.getAttribute('width') === '50%') own.width = '50%'
            return toReact(cell, column, depth + 2, own)
          }),
        )
      }),
    )
  }
  return createElement(name, attributes(checks), ...inner())
}

/** The lines of a formula that has line breaks and no table (`a \\ b`). */
function linesOf(row: Element): Element[][] {
  const lines: Element[][] = [[]]
  for (const child of childrenOf(row))
    if (child.localName === 'mspace' && child.getAttribute('linebreak'))
      lines.push([])
    else lines.at(-1)!.push(child)
  return lines
}

/**
 * The elements of a formula from the MathML text of the worker. The text
 * never becomes a part of the page: a document with no window reads it, and
 * each element and each attribute here comes from the lists above.
 *
 * @returns The content of the `math` element, or undefined for a text with
 *   something outside the lists.
 */
export function mathElements(markup: string): ReactNode {
  const math = new DOMParser()
    .parseFromString(markup, 'text/html')
    .querySelector('math')
  if (!math) return undefined
  try {
    const [semantics] = childrenOf(math)
    const row = semantics?.localName === 'semantics' && semantics.children[0]
    const lines = row && row.localName === 'mrow' ? linesOf(row) : []
    if (lines.length < 2)
      return childrenOf(math).map((child, index) => toReact(child, index, 1))
    return createElement(
      'mtable',
      { displaystyle: 'true' },
      ...lines.map((line, index) =>
        createElement(
          'mtr',
          { key: index },
          createElement(
            'mtd',
            null,
            ...line.map((child, place) => toReact(child, place, 4)),
          ),
        ),
      ),
    )
  } catch (error) {
    if (error instanceof Refused) return undefined
    throw error
  }
}
