import { describe, expect, it } from 'vitest'
import { parseMarkdown } from '../src/shared/markdown/markdown-document'

interface Node {
  type: string
  tagName?: string
  value?: string
  properties?: { display?: string }
  children?: Node[]
}

/** The formulas of a text: `[source, display]`. */
function formulas(text: string) {
  const found: [string, boolean][] = []
  const walk = (node: Node) => {
    if (node.tagName === 'formula')
      found.push([
        node.children?.[0]?.value ?? '',
        node.properties?.display === 'block',
      ])
    else node.children?.forEach(walk)
  }
  walk(parseMarkdown(text, 'p-').tree as Node)
  return found
}

/** The text of the tree, without its elements. */
function shown(text: string) {
  const read = (node: Node): string =>
    node.value ?? node.children?.map(read).join('') ?? ''
  return read(parseMarkdown(text, 'p-').tree as Node).trim()
}

// The rules of GitHub for `$` (docs/conventions/design.md, "Diagrams and
// math").
describe('formulas in Markdown text', () => {
  it.each([
    ['The root $x_1 + x_2$ is real.', 'x_1 + x_2', false],
    ['($a$)', 'a', false],
    ['$`a_1 $ b`$', 'a_1 $ b', false],
    ['In a line $$x^2$$ of text', 'x^2', true],
    ['$$x$$', 'x', true],
    ['$$ x = 1 $$', 'x = 1', true],
    ['$$\nx = 1\n$$', 'x = 1', true],
    ['$$\na &= b \\\\\n  &= c\n$$  ', 'a &= b \\\\\n  &= c', true],
    ['> $$\n> x\n> $$', 'x', true],
    ['- $$\n  x\n  $$', 'x', true],
    ['$$\\text{if $x$ is}$$', '\\text{if $x$ is}', true],
    ['cost $\\$5$ now', '\\$5', false],
    ['값은 $x$, 그리고', 'x', false],
    ['*with $a*b$ in it*', 'a*b', false],
  ])('finds the formula of %j', (text, source, display) => {
    expect(formulas(text)).toEqual([[source, display]])
  })

  it('finds each formula of a line and of a table', () => {
    expect(formulas('$a$ and $b$')).toEqual([
      ['a', false],
      ['b', false],
    ])
    expect(formulas('| $a$ | b |\n| - | - |\n| $c$ | $5 |')).toEqual([
      ['a', false],
      ['c', false],
    ])
  })

  it.each([
    'It costs $5 or $6.',
    'From $5-$10 to $20-$30',
    '$1,000 and $2,000',
    'US$5 and US$6',
    'echo $HOME and $PATH',
    '$HOME/$USER/file',
    'kill $$ and wait $$ now',
    'a $ b $ c',
    '$ x$',
    '$x $',
    '$x$y',
    '$x\ny$',
    '$$',
    '$$$$',
    '$$ $$',
    'text $$\nx\n$$',
    '$$\nx\n$$ text',
    '\\$x$',
  ])('keeps the text %j', (text) => {
    expect(formulas(text)).toEqual([])
    expect(shown(text)).toContain('$')
  })

  it('keeps the dollar signs of code', () => {
    expect(formulas('`$x$` and\n\n```sh\necho $x$\n```')).toEqual([])
  })

  it('takes linear time on many dollar signs', () => {
    for (const part of ['$a ', '$$a ', '$', '$`a '])
      parseMarkdown(part.repeat(5_000), 'p-')
  }, 3_000)
})
