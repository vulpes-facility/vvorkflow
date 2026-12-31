import { DRAWING_LIMITS } from '../../blocks/drawing-limits'
import { numbersOf, pathLength } from './path-length'

/** The picture of a diagram, for an `<img>`. */
export interface DiagramPicture {
  /** An SVG image as a `data:` URL. */
  url: string
  width: number
  height: number
  /** The title that the document gives the diagram (`accTitle`). */
  title?: string
}

type Values = Map<string, string>

const words = (text: string) => new Set(text.split(/\s+/))

const shapes = words('path rect circle ellipse line polygon polyline')
const elements = new Set([
  ...shapes,
  ...words('svg g text tspan title desc defs linearGradient stop'),
])
/** A picture of a document stands still, so these go away. */
const movements = words('animate animateMotion')
const attributes = words(
  `id x y x1 y1 x2 y2 cx cy r rx ry dx dy d points transform fill fill-opacity
  fill-rule clip-rule stroke stroke-width stroke-dasharray stroke-dashoffset
  stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity opacity color
  font-family font-size font-weight font-style text-anchor dominant-baseline
  text-decoration letter-spacing xml:space offset stop-color stop-opacity
  gradientUnits width height`,
)

const tag = /<(\/?)([A-Za-z]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/y

/** A length that is never smaller than the outline of a shape. */
function outlineOf(shape: string, values: Values): number {
  const of = (name: string) => numbersOf(values.get(name))[0] ?? 0
  switch (shape) {
    case 'path':
      return pathLength(values.get('d') ?? '')
    case 'line':
      return Math.abs(of('x2') - of('x1')) + Math.abs(of('y2') - of('y1'))
    case 'rect':
      return 2 * (of('width') + of('height'))
    case 'circle':
      return 7 * of('r')
    case 'ellipse':
      return 7 * Math.max(of('rx'), of('ry'))
    default:
      return pathLength(`M${values.get('points') ?? ''}Z`)
  }
}

/**
 * How much work the line of an element is. A length that is not a number of
 * pixels goes away, and so does a line that would count for the shapes of a
 * group, except for the thin one that the library gives the picture.
 */
function lineOf(name: string, values: Values) {
  for (const key of ['stroke-width', 'stroke-dasharray'])
    if (!/^[\d.,\spx]*$/.test(values.get(key) ?? '')) values.delete(key)
  const width = numbersOf(values.get('stroke-width'))[0] ?? 0
  if (shapes.has(name)) return { dashes: dashesOf(name, values), width }
  values.delete('stroke-dasharray')
  if (width > 10) values.delete('stroke-width')
  return { dashes: 0, width: 0 }
}

/** How many dashes and spaces the outline of a shape has. */
function dashesOf(shape: string, values: Values): number {
  const dashes = numbersOf(values.get('stroke-dasharray'))
  const pattern = dashes.reduce((sum, dash) => sum + dash, 0)
  if (pattern === 0) return 0
  if (!(pattern >= DRAWING_LIMITS.pattern)) return Infinity
  return (outlineOf(shape, values) * dashes.length) / pattern
}

/** The size of a picture with no side over the limit. */
function sizeOf(viewBox: string | undefined) {
  const [, , width = 0, height = 0] = numbersOf(viewBox)
  const scale = Math.min(1, DRAWING_LIMITS.side / Math.max(width, height))
  return width > 0 && height > 0
    ? {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      }
    : undefined
}

const marks: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&amp;': '&',
}

/** The title at the start of an SVG text. */
const titleOf = (markup: string) =>
  /^<svg[^>]*><title[^>]*>([^<]+)</
    .exec(markup)?.[1]
    ?.replace(/&(?:lt|gt|quot|amp);/g, (mark) => marks[mark]!)
    .slice(0, 300)

/**
 * Makes the picture of a diagram from the SVG text of the block worker, which
 * the window does not trust. The text becomes an `<img>`, so it has no script
 * and no request, and never goes into the page.
 *
 * The text is written again with only the elements and the attributes of the
 * lists. A link becomes a group, and movements go away. Another element, such
 * as `image`, `use` or `style`, refuses the picture, and so does a text that
 * is not a tree of these elements, or that is outside {@link DRAWING_LIMITS}:
 * a browser draws each dash and each part of a wide line, so very small
 * dashes and very wide lines can stop the window.
 *
 * @returns The picture, or undefined for a text that the window refuses.
 */
export function diagramPicture(markup: string): DiagramPicture | undefined {
  if (markup.length > DRAWING_LIMITS.picture) return undefined
  let size: ReturnType<typeof sizeOf>
  let written = ''
  let depth = 0
  let dashes = 0
  let widths = 0
  let at = 0
  while (at < markup.length) {
    tag.lastIndex = at
    const [text, close, found = '', list = '', empty] = tag.exec(markup) ?? []
    if (text === undefined) return undefined
    // The text up to the next element.
    const next = markup.indexOf('<', at + 1)
    const end = next < 0 ? markup.length : next
    const after = markup.slice(at + text.length, end)
    at = end
    if (movements.has(found)) {
      written += after
      continue
    }
    const name = found === 'a' ? 'g' : found
    if (!elements.has(name)) return undefined
    if (close) {
      depth -= 1
      written += `</${name}>${after}`
      continue
    }
    const values: Values = new Map()
    for (const [, key = '', value = ''] of list.matchAll(
      /([\w:-]+)="([^"]*)"/g,
    ))
      if (attributes.has(key)) values.set(key, value)
    written += `<${name}`
    // The first element is the picture, and no other one is.
    if ((name === 'svg') !== (written === '<svg')) return undefined
    if (name === 'svg') {
      const viewBox = /\sviewBox="([^"]*)"/.exec(list)?.[1]
      size = sizeOf(viewBox)
      if (!size) return undefined
      written += ` xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"`
      values.set('width', `${size.width}`).set('height', `${size.height}`)
    }
    const line = lineOf(name, values)
    dashes += line.dashes
    widths += line.width
    if (!(dashes <= DRAWING_LIMITS.dashes && widths <= DRAWING_LIMITS.widths))
      return undefined
    for (const [key, value] of values) written += ` ${key}="${value}"`
    written += `${empty}>${after}`
    if (!empty) depth += 1
    if (depth > DRAWING_LIMITS.elements) return undefined
  }
  if (!size || depth !== 0) return undefined
  try {
    const url = `data:image/svg+xml,${encodeURIComponent(written)}`
    return { ...size, url, title: titleOf(written) }
  } catch {
    // A half of a surrogate pair has no place in a URL.
    return undefined
  }
}
