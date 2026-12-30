import type { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { blockElements } from './block-elements'
import { markInlineLinks } from './markdown-links'
import { classifyImageSource, type ImageSource } from './markdown-urls'
import { mathSyntax } from './math-syntax'
import { rawImages } from './raw-images'

/** The HTML tree of a Markdown text, which the preview renders. */
export type MarkdownTree = Parameters<typeof toJsxRuntime>[0]

/**
 * A Markdown text, parsed once for each change of it: the tree that the
 * preview renders, and the sources of the images that the tree shows.
 */
export interface MarkdownDocument {
  tree: MarkdownTree
  images: ImageSource[]
  /** The prefix of the ids of the tree. */
  prefix: string
}

interface HastNode {
  type: string
  tagName?: string
  properties?: { src?: unknown }
  children?: HastNode[]
}

/**
 * Parses a Markdown text once: GitHub Flavored Markdown, with no raw HTML.
 * The images are the inline and the reference-style images of the tree, and
 * the Markdown images that stand for the `img` of raw HTML.
 *
 * @param prefix Goes before each id that the text makes, such as the id of a
 *   footnote, so that two previews on one page have no id in common.
 */
export function parseMarkdown(text: string, prefix: string): MarkdownDocument {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(mathSyntax)
    .use(rawImages)
    .use(remarkRehype, { clobberPrefix: prefix })
    .use(blockElements)
    .use(markInlineLinks)
  const tree = processor.runSync(processor.parse(text))
  const images: ImageSource[] = []
  const walk = (node: HastNode) => {
    if (node.type === 'element' && node.tagName === 'img') {
      const { src } = node.properties ?? {}
      if (typeof src === 'string') images.push(classifyImageSource(src))
    }
    node.children?.forEach(walk)
  }
  walk(tree as HastNode)
  return { tree, images, prefix }
}
