import { expect, it } from 'vitest'
import { parseMarkdown } from '../src/pages/workbench/model/markdown-document.ts'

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
    expect.objectContaining({ kind: 'remote', host: 'example.com' }),
  ])
  const tree = elements(document.tree)
  // Raw HTML is gone, as in the preview.
  expect(tree.filter(({ tagName }) => tagName === 'img')).toHaveLength(2)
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
