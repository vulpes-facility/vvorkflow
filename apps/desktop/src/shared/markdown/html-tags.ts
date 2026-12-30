import { decodeNamedCharacterReference } from 'decode-named-character-reference'

/** A tag of an HTML text. */
export interface HtmlTag {
  /** The name, in lower case. */
  name: string
  /** True for an end tag, such as `</p>`. */
  end: boolean
  /** The attributes by their name in lower case. The first of a name counts. */
  attributes: ReadonlyMap<string, string>
}

/**
 * The elements whose content is text and not tags for a browser that runs
 * scripts, and `template`, whose content does not show.
 */
const hidden = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'script',
  'style',
  'template',
  'textarea',
  'title',
  'xmp',
])

/** The text that a sticky pattern matches at `at`, which can be empty. */
function textAt(pattern: RegExp, html: string, at: number): string {
  pattern.lastIndex = at
  return pattern.exec(html)?.[0] ?? ''
}

/**
 * Finds the tags of an HTML text in pieces, as a browser would, and skips the
 * comments and the content that does not show. It makes no element: a caller
 * reads only the names and the attributes that it knows. A tag, a comment or
 * a quote that does not end drops the rest of its piece. Each character is
 * read a fixed number of times, so the work grows in step with the text.
 */
export class HtmlTagReader {
  /** The element of an earlier tag whose content goes on. */
  private inside?: string;

  *read(html: string): Generator<HtmlTag> {
    let at = 0
    for (;;) {
      if (this.inside) {
        const close = new RegExp(`</${this.inside}(?=[\\t\\n\\f\\r />])`, 'gi')
        close.lastIndex = at
        const found = close.exec(html)
        if (!found) return
        this.inside = undefined
        at = found.index
      }
      at = html.indexOf('<', at)
      if (at === -1) return
      const name = textAt(/<\/?[a-z][^\t\n\f\r />]*/iy, html, at)
      if (!name) {
        const end = endOfNoTag(html, at)
        if (end === -1) return
        at = end
        continue
      }
      const attributes = new Map<string, string>()
      at = readAttributes(html, at + name.length, attributes)
      if (at === -1) return
      const end = name[1] === '/'
      const tag = name.slice(end ? 2 : 1).toLowerCase()
      if (!end && hidden.has(tag)) this.inside = tag
      yield { name: tag, end, attributes }
    }
  }
}

/** The end of a `<` that starts no tag, or -1 when it goes to the end. */
function endOfNoTag(html: string, at: number): number {
  if (html.startsWith('<!--', at)) {
    // `<!-->` is a whole comment.
    const end = html.indexOf('-->', at + 2)
    return end === -1 ? -1 : end + 3
  }
  // A declaration, such as `<!doctype html>` or `<?xml ?>`, ends at its `>`.
  if (!/[!?/]/.test(html[at + 1] ?? '')) return at + 1
  const end = html.indexOf('>', at)
  return end === -1 ? -1 : end + 1
}

/**
 * Reads the attributes from `at` into `attributes`.
 *
 * @returns The end of the tag, or -1 for a tag that does not end.
 */
function readAttributes(
  html: string,
  at: number,
  attributes: Map<string, string>,
): number {
  for (;;) {
    at += textAt(/[\t\n\f\r /]*/y, html, at).length
    if (at >= html.length) return -1
    if (html[at] === '>') return at + 1
    const name = textAt(/.[^\t\n\f\r />=]*/sy, html, at)
    at += name.length
    let value = ''
    const equals = textAt(/[\t\n\f\r ]*=[\t\n\f\r ]*/y, html, at)
    if (equals) {
      at += equals.length
      const quote = html[at]
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, at + 1)
        if (end === -1) return -1
        value = html.slice(at + 1, end)
        at = end + 1
      } else {
        value = textAt(/[^\t\n\f\r >]*/y, html, at)
        at += value.length
      }
    }
    const key = name.toLowerCase()
    if (!attributes.has(key)) attributes.set(key, decodeReferences(value))
  }
}

/** Decodes the character references of an attribute, such as `&amp;`. */
function decodeReferences(value: string): string {
  return value.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,31}));/gi,
    (written, decimal?: string, hex?: string, name?: string) => {
      if (name) return decodeNamedCharacterReference(name) || written
      const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16)
      const valid = code > 0 && code <= 0x10ffff && code >> 11 !== 0x1b
      return valid ? String.fromCodePoint(code) : '\ufffd'
    },
  )
}
