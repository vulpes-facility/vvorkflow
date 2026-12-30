import { describe, expect, it } from 'vitest'
import { parseMarkdown } from '../src/shared/markdown/markdown-document'

interface Node {
  type: string
  tagName?: string
  value?: string
  properties?: { display?: string }
  children?: Node[]
}

/** The formulas of a text: the source, and where it shows. */
function formulas(text: string) {
  const found: [string, string][] = []
  const walk = (node: Node) => {
    const alone = node.tagName === 'formula-block'
    if (alone || node.tagName === 'formula')
      found.push([
        node.children?.[0]?.value ?? '',
        alone ? 'alone' : (node.properties?.display ?? ''),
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
    ['The root $x_1 + x_2$ is real.', 'x_1 + x_2', 'inline'],
    ['($a$)', 'a', 'inline'],
    ['$`a_1 $ b`$', 'a_1 $ b', 'inline'],
    ['In a line $$x^2$$ of text', 'x^2', 'block'],
    ['$$x$$', 'x', 'alone'],
    ['$$ x = 1 $$', 'x = 1', 'alone'],
    ['$$\nx = 1\n$$', 'x = 1', 'alone'],
    ['$$\na &= b \\\\\n  &= c\n$$  ', 'a &= b \\\\\n  &= c', 'alone'],
    ['> $$\n> x\n> $$', 'x', 'alone'],
    ['- $$\n  x\n  $$', 'x', 'block'],
    ['$$\\text{if $x$ is}$$', '\\text{if $x$ is}', 'alone'],
    ['cost $\\$5$ now', '\\$5', 'inline'],
    ['값은 $x$, 그리고', 'x', 'inline'],
    ['*with $a*b$ in it*', 'a*b', 'inline'],
  ])('finds the formula of %j', (text, source, place) => {
    expect(formulas(text)).toEqual([[source, place]])
  })

  it('finds each formula of a line and of a table, and keeps the text', () => {
    expect(shown('Of $a$ and $b$, or `c` and $$d$$ too.')).toBe(
      'Of a and b, or c and d too.',
    )
    expect(formulas('$a$ and $b$')).toEqual([
      ['a', 'inline'],
      ['b', 'inline'],
    ])
    expect(formulas('| $a$ | b |\n| - | - |\n| $c$ | $5 |')).toEqual([
      ['a', 'inline'],
      ['c', 'inline'],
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

  it('takes a fence with the language math as a formula', () => {
    expect(formulas('```math\na_1\n+ b\n```')).toEqual([['a_1\n+ b', 'alone']])
    expect(formulas('~~~Math\nx\n~~~')).toEqual([['x', 'alone']])
    expect(formulas('```math\n```\n\n```mathematica\nx\n```')).toEqual([])
  })

  it('keeps the dollar signs of code', () => {
    expect(formulas('`$x$` and\n\n```sh\necho $x$\n```')).toEqual([])
  })

  it('takes linear time on many dollar signs', () => {
    for (const part of ['$a ', '$$a ', '$', '$`a '])
      parseMarkdown(part.repeat(5_000), 'p-')
  }, 3_000)
})
