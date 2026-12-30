import { expect, it } from 'vitest'
import { isMarkdown } from '../src/shared/markdown/is-markdown.ts'
import { parseMarkdown } from '../src/shared/markdown/markdown-document.ts'

/** The elements of a tree, depth first, with their properties. */
function elements(
  node: unknown,
): { tagName: string; properties: Record<string, unknown> }[] {
  const { type, tagName, properties, children } = node as {
    type: string
    tagName?: string
    properties?: Record<string, unknown>
    children?: unknown[]
  }
  return [
    ...(type === 'element' && tagName
      ? [{ tagName, properties: properties ?? {} }]
      : []),
    ...(children ?? []).flatMap(elements),
  ]
}

it('parses a text once into the tree that the preview shows and the images of that tree', () => {
  const document = parseMarkdown(
    [
      'A [link](https://example.com) in a sentence, and a note[^1].',
      '![local](img/a.png) ![remote](https://example.com/b.png)',
      '<img src="https://example.com/raw.png">',
      '[^1]: The note.',
    ].join('\n\n'),
    'md-a-',
  )
  expect(document.images).toEqual([
    { kind: 'local', path: 'img/a.png' },
    expect.objectContaining({ url: 'https://example.com/b.png' }),
    // The image of raw HTML is a Markdown image, and its HTML is gone.
    expect.objectContaining({ url: 'https://example.com/raw.png' }),
  ])
  const tree = elements(document.tree)
  expect(tree.filter(({ tagName }) => tagName === 'img')).toHaveLength(3)
  // The ids of the text have the prefix of the preview.
  expect(
    tree.some(({ properties }) => String(properties.id).startsWith('md-a-fn')),
  ).toBe(true)
  // A link in a sentence is marked for the target size check.
  expect(
    tree.find(({ properties }) => properties.href === 'https://example.com')
      ?.properties.dataInlineLink,
  ).toBeDefined()
})

it('offers previews only for Markdown file extensions on both platforms', () => {
  for (const path of [
    'README.md',
    'docs/index.Markdown',
    'a.mdown',
    'b.mkd',
    'c.mkdn',
  ]) {
    expect(isMarkdown(path)).toBe(true)
  }
  for (const path of ['README', 'a.md.ts', 'folder.md/notes.txt', 'page.mdx']) {
    expect(isMarkdown(path)).toBe(false)
  }
})
