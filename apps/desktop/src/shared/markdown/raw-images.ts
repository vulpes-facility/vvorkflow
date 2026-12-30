import type { ColorScheme } from '../lib/color-scheme'
import { HtmlTagReader, type HtmlTag } from './html-tags'
import type { DocumentSize } from './image-size'

/** A node of the Markdown tree, as far as this plugin reads and writes it. */
interface MarkdownNode {
  type: string
  value?: string
  children?: MarkdownNode[]
}

/** An address of a raw image, for one color scheme when it has two. */
interface Address {
  src: string
  scheme?: ColorScheme
}

/** The parents whose raw HTML is a block, and not a part of a line. */
const blocks = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])

/** The two values of `media` that pick a source of a `picture`. */
const schemes: Record<string, ColorScheme | undefined> = {
  '(prefers-color-scheme:dark)': 'dark',
  '(prefers-color-scheme:light)': 'light',
}

/**
 * A remark plugin. It puts a normal Markdown image in the place of each `img`
 * of the raw HTML, and drops the raw HTML
 * (`docs/conventions/design.md`, "Markdown preview and media viewer", rule 1).
 *
 * It takes only the address, the text alternative and the size, so the rest
 * of the preview treats the image as an image that Markdown wrote. An error
 * in the reading can give a wrong address, and never an element.
 */
export function rawImages() {
  return (tree: MarkdownNode) => {
    const walk = (parent: MarkdownNode) => {
      const block = blocks.has(parent.type)
      let reader = new RawImageReader()
      parent.children = parent.children?.flatMap((node) => {
        if (node.type !== 'html') {
          walk(node)
          return [node]
        }
        // The tags of a line are one node each. A block is a whole node, and
        // what it leaves open does not reach the next block.
        if (block) reader = new RawImageReader()
        const images = reader.read(node.value ?? '')
        return block && images.length > 0
          ? [{ type: 'paragraph', children: images }]
          : images
      })
    }
    walk(tree)
  }
}

/** Reads the images of raw HTML in pieces: a block, or the tags of a line. */
class RawImageReader {
  private readonly tags = new HtmlTagReader()
  /** The addresses of the open `picture`, for each color scheme. */
  private picture?: Partial<Record<ColorScheme, string>>

  read(html: string): MarkdownNode[] {
    const nodes: MarkdownNode[] = []
    for (const tag of this.tags.read(html)) {
      if (tag.name === 'picture') this.picture = tag.end ? undefined : {}
      else if (tag.name === 'source' && this.picture) {
        const scheme = schemes[mediaOf(tag)]
        const src = firstAddress(tag.attributes.get('srcset'))
        if (scheme && src) this.picture[scheme] ??= src
      } else if (tag.name === 'img' && !tag.end) {
        // A space keeps the images of a block apart, as a line break does.
        if (nodes.length > 0) nodes.push({ type: 'text', value: ' ' })
        nodes.push(...imageNodes(tag, this.picture))
        // One `picture` is one image, also when its end tag is missing.
        this.picture = undefined
      }
    }
    return nodes
  }
}

/** The media query of a `source`, in lower case and with no white space. */
const mediaOf = ({ attributes }: HtmlTag) =>
  (attributes.get('media') ?? '').toLowerCase().replaceAll(/\s/g, '')

/**
 * The first address of a `srcset`, such as `a.png` of `a.png 1x, b.png 2x`.
 * The preview reads no density and no width, so that one place has one file.
 */
function firstAddress(srcset = ''): string | undefined {
  const address = /[^\s,]\S*/.exec(srcset)?.[0]
  let end = address?.length ?? 0
  while (address?.[end - 1] === ',') end -= 1
  return address?.slice(0, end)
}

/** The images of an `img`: one, or one for each color scheme. */
function imageNodes(
  { attributes }: HtmlTag,
  picture: Partial<Record<ColorScheme, string>> = {},
): MarkdownNode[] {
  const src = attributes.get('src')?.trim()
  const { dark = src, light = src } = picture
  const addresses: Address[] =
    dark === light
      ? [{ src: dark ?? '' }]
      : [
          { src: dark ?? '', scheme: 'dark' },
          { src: light ?? '', scheme: 'light' },
        ]
  return addresses
    .filter((address) => address.src !== '')
    .map((address) => ({
      type: 'image',
      url: address.src,
      alt: attributes.get('alt') ?? '',
      data: {
        hProperties: { ...sizeOf(attributes), dataScheme: address.scheme },
      },
    }))
}

/**
 * The size of an `img`: whole numbers of 1 to 10,000 CSS pixels, and for the
 * width also 1 to 100 percent of the line. Each other value does not count.
 */
function sizeOf(attributes: HtmlTag['attributes']): DocumentSize {
  const read = (name: string) => {
    const [, digits, unit] =
      /^\s*(\d{1,5})(px|%)?\s*$/i.exec(attributes.get(name) ?? '') ?? []
    const value = Number(digits)
    const percent = unit === '%'
    return value >= 1 && value <= (percent ? 100 : 10_000)
      ? { value, percent }
      : undefined
  }
  const width = read('width')
  const height = read('height')
  return {
    width: width?.percent ? `${width.value}%` : width?.value,
    height: height?.percent ? undefined : height?.value,
  }
}
