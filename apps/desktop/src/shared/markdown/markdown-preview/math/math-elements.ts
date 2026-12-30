import { createElement, type CSSProperties, type ReactNode } from 'react'
import { MARKUP_LIMITS } from '../../blocks/markup-weight'
import './math.css'
import { checkedAttributes, length } from './math-attributes'
import { mathLetters } from './math-letters'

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

/** The room over and under each row, to which a table adds its own gap. */
const rowSpace = '0.15em'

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
    // The value for the block in a cell, which a formula is.
    textAlign: (side === 'left' || side === 'right'
      ? `-webkit-${side}`
      : '-webkit-center') as CSSProperties['textAlign'],
    paddingLeft: half(at(columnGaps, column - 1)),
    paddingRight: last ? '0' : half(at(columnGaps, column)),
    paddingTop: `calc(${rowSpace} + ${half(at(rowGaps, row - 1))})`,
    paddingBottom: `calc(${rowSpace} + ${half(at(rowGaps, row))})`,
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

/** A part of a formula in the tree, and its place there. */
interface Part {
  element: Element
  key: number
  depth: number
  style?: CSSProperties
}

/** The attributes of a part that stay. */
function attributesOf({ element, key, style }: Part) {
  const attributes = checkedAttributes(element)
  if (!attributes) throw new Refused(element.localName)
  return { key, style, ...attributes }
}

const drawAll = (elements: readonly Element[], depth: number) =>
  elements.map((element, key) => draw({ element, key, depth }))

/** A row with the content of a part, for what MathML Core does not have. */
const row = (part: Part, style?: CSSProperties) =>
  createElement(
    'mrow',
    { key: part.key, style: { ...part.style, ...style } },
    ...drawAll(childrenOf(part.element), part.depth + 1),
  )

/** The accents that the font can stretch, by the ones of the library. */
const accents: Readonly<Record<string, string>> = {
  '^': '\u0302',
  '~': '\u0303',
}
/** The arrow of `\\vec`, which WebKit puts far over its letter. */
const vector = '\u20d7'

/** A letter, a number, a sign or a text. */
function drawToken(part: Part): ReactNode {
  const { element } = part
  const name = element.localName
  // The library puts a bold formula in one letter.
  if (element.children.length > 0) return row(part)
  const variant = element.getAttribute('mathvariant') ?? ''
  const text = element.textContent ?? ''
  const stretches = element.getAttribute('stretchy') === 'true'
  if (text === vector)
    return createElement(
      name,
      { ...attributesOf(part), stretchy: 'false', mathsize: '0.6em' },
      '\u2192',
    )
  return createElement(
    name,
    {
      ...attributesOf(part),
      ...(variant === 'normal' && name === 'mi'
        ? { mathvariant: 'normal' }
        : undefined),
    },
    stretches && Object.hasOwn(accents, text)
      ? accents[text]
      : mathLetters(text, variant),
  )
}

/** A part with a sign over or under it: a line is a border of the part. */
function drawAccent(part: Part): ReactNode {
  const { element, depth } = part
  const [body, sign] = childrenOf(element)
  if (body && sign?.localName === 'mo' && sign.textContent === '\u203e')
    return createElement(
      'mrow',
      {
        key: part.key,
        style:
          element.localName === 'mover'
            ? { borderTop: line, paddingTop: '0.12em' }
            : { borderBottom: line, paddingBottom: '0.12em' },
      },
      draw({ element: body, key: 0, depth: depth + 1 }),
    )
  return drawPlain(part)
}

/** The parts that stand beside or around their place, as in `\mathllap`. */
const shifts: Readonly<Record<string, string>> = {
  '-1width': 'translateX(-100%)',
  '-0.5width': 'translateX(-50%)',
}

/** A part with its own room: `\fbox`, `\raisebox` or `\mathclap`. */
function drawPadded(part: Part): ReactNode {
  const { element, depth } = part
  /** The room that `+6pt` adds, on both sides. */
  const added = (name: string) => {
    const value = element.getAttribute(name)
    return value?.startsWith('+') ? half(value.slice(1)) : '0'
  }
  const padding = `${added('height')} ${added('width')}`
  if (padding !== '0 0')
    return row(part, {
      padding,
      background: checkedAttributes(element)?.mathbackground,
    })
  const transform = shifts[element.getAttribute('lspace') ?? '']
  if (!transform) return drawPlain(part)
  return createElement(
    'mpadded',
    attributesOf(part),
    row({ element, key: 0, depth }, { transform }),
  )
}

/** Whether a cell only holds the free space beside a formula with a number. */
const isSpace = (cell: Element | null) =>
  !!cell &&
  !cell.hasChildNodes() &&
  (cell.hasAttribute('width') || cell.hasAttribute('class'))

/**
 * A table. MathML Core cannot give the rest of the line to a cell, so the
 * number of a formula stands next to it, and not at the end of the line.
 */
function drawTable(part: Part): ReactNode {
  const { element, depth } = part
  const rows = childrenOf(element)
  const table: Table = {
    rows: rows.length,
    align: words(element, 'columnalign'),
    columnGaps: words(element, 'columnspacing'),
    rowGaps: words(element, 'rowspacing'),
    columnLines: words(element, 'columnlines'),
    rowLines: words(element, 'rowlines'),
  }
  return createElement(
    'mtable',
    attributesOf(part),
    ...rows.map((element, index) => {
      if (element.localName !== 'mtr') throw new Refused(element.localName)
      const cells = childrenOf(element).filter((cell) => !isSpace(cell))
      return createElement(
        'mtr',
        { key: index },
        ...cells.map((cell, column) => {
          if (cell.localName !== 'mtd') throw new Refused(cell.localName)
          const last = column === cells.length - 1
          const style = cellStyle(table, index, column, last)
          if (column > 0 && isSpace(cell.previousElementSibling))
            style.paddingLeft = '2em'
          return createElement(
            'mtd',
            { key: column, style },
            // One child with an alignment of its own: WebKit aligns each child
            // of a cell alone, and each part inside takes the alignment.
            row(
              { element: cell, key: 0, depth: depth + 2 },
              { textAlign: 'start' },
            ),
          )
        }),
      )
    }),
  )
}

const drawPlain = (part: Part): ReactNode =>
  createElement(
    part.element.localName,
    attributesOf(part),
    ...drawAll(childrenOf(part.element), part.depth + 1),
  )

/** The elements that the browsers do not draw as the library writes them. */
const special: Readonly<Record<string, (part: Part) => ReactNode>> = {
  // The source of the formula, which is the name of the formula already.
  annotation: () => null,
  semantics: (part) => row(part),
  menclose: (part) =>
    row(part, enclosing(part.element.getAttribute('notation') ?? '')),
  mi: drawToken,
  mn: drawToken,
  mo: drawToken,
  mtext: drawToken,
  mover: drawAccent,
  munder: drawAccent,
  mpadded: drawPadded,
  mtable: drawTable,
}

function draw(part: Part): ReactNode {
  const name = part.element.localName
  if (part.depth > MARKUP_LIMITS.depth) throw new Refused('depth')
  return (Object.hasOwn(special, name) ? special[name]! : drawPlain)(part)
}

/** The lines of a formula that has line breaks and no table (`a \\ b`). */
function linesOf(math: Element): Element[][] {
  const lines: Element[][] = [[]]
  const content = math.querySelector(':scope > semantics > mrow')
  for (const child of content?.children ?? [])
    if (child.localName === 'mspace' && child.hasAttribute('linebreak'))
      lines.push([])
    else lines.at(-1)!.push(child)
  return lines
}

/**
 * The elements of a formula from the MathML text of the worker. The text
 * never becomes a part of the page: a document with no window reads it, and
 * each element and each attribute here comes from the lists of this folder.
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
    const lines = linesOf(math)
    if (lines.length === 1) return drawAll(childrenOf(math), 1)
    const style = { padding: `${rowSpace} 0` }
    return createElement(
      'mtable',
      { displaystyle: 'true' },
      ...lines.map((parts, key) =>
        createElement(
          'mtr',
          { key },
          createElement('mtd', { style }, ...drawAll(parts, 4)),
        ),
      ),
    )
  } catch (error) {
    if (error instanceof Refused) return undefined
    throw error
  }
}
