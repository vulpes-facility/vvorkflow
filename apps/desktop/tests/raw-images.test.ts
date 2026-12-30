import { describe, expect, it } from 'vitest'
import { parseMarkdown } from '@/shared/markdown/markdown-document'

interface Node {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

/** The nodes of the tree of a Markdown text, depth first. */
function nodesOf(text: string): Node[] {
  const flat = (node: Node): Node[] => [
    node,
    ...(node.children ?? []).flatMap(flat),
  ]
  return flat(parseMarkdown(text, 'md-').tree as unknown as Node)
}

/** The properties of the images of the tree, with no empty ones. */
const imagesOf = (text: string) =>
  nodesOf(text)
    .filter(({ tagName }) => tagName === 'img')
    .map(({ properties }) => JSON.parse(JSON.stringify(properties)) as object)

const image = (src: string, more: object = {}) => ({ src, alt: '', ...more })

describe('an image of raw HTML', () => {
  it.each([
    [
      'alone in a block',
      '<img src="a.png" alt="A">',
      [{ src: 'a.png', alt: 'A' }],
    ],
    ['in a line', 'Text <img src=a.png> text', [image('a.png')]],
    ['in a heading', '# <img src="a.png"> Title', [image('a.png')]],
    ['in a list', '- <img src="a.png">\n- b', [image('a.png')]],
    ['in a table', '| a |\n| - |\n| <img src="a.png"> |', [image('a.png')]],
    ['in capitals', "<IMG SRC='a.png'>", [image('a.png')]],
    ['with a slash', '<img src="a.png"/>', [image('a.png')]],
    [
      'in a centered block with more images',
      '<p align="center">\n  <img src="a.png">\n  <img src="b.png">\n</p>',
      [image('a.png'), image('b.png')],
    ],
    [
      'after other attributes that a browser reads',
      `<div><img data-a='>' title="<img src=x.png>" = src="a.png"></div>`,
      [image('a.png')],
    ],
    ['with no address', '<img alt="A">\n\n<img src="">', []],
    ['with only a srcset', '<img srcset="a.png 2x">', []],
    ['with the name of another element', '<imgs src="a.png">', []],
  ])('%s', (_, text, images) => {
    expect(imagesOf(text)).toEqual(images)
  })

  it('makes no link from the link around it', () => {
    for (const text of [
      '<a href="https://example.com"><img src="a.png"></a>',
      'Text <a href="https://example.com"><img src="a.png"></a> text',
    ]) {
      expect(imagesOf(text)).toEqual([image('a.png')])
      expect(nodesOf(text).some(({ tagName }) => tagName === 'a')).toBe(false)
    }
  })

  it('keeps only its address, its text alternative and its size', () => {
    expect(
      imagesOf(
        '<img src="a.png" id="x" class="y" style="position:fixed" onerror="alert(1)" onload="alert(2)" srcset="b.png 2x" usemap="#m" crossorigin title="t" loading="eager">',
      ),
    ).toEqual([image('a.png')])
  })

  it('takes the first of two attributes with one name', () => {
    expect(
      imagesOf('<img src="a.png" SRC="https://example.com/b.png" src=c.png>'),
    ).toEqual([image('a.png')])
  })

  it('decodes the character references of its values', () => {
    expect(
      imagesOf(
        '<img src="a.png?x=1&amp;y=2" alt="&lt;b&gt; &#65;&#x42; &copy; &none; &#0;">',
      ),
    ).toEqual([{ src: 'a.png?x=1&y=2', alt: '<b> AB \u00a9 &none; \ufffd' }])
  })

  it('follows the rules of the addresses, also when a scheme is encoded', () => {
    const { images } = parseMarkdown(
      [
        '<img src="docs/a.png">',
        '<img src="//example.com/a.png">',
        '<img src="java&#115;cript&colon;alert(1)">',
        '<img src="java&#9;script:alert(1)">',
        '<img src="data:image/svg+xml,x">',
        '<img src="https&#58;//user:pass@example.com/a.png">',
        '<img src="file:///etc/passwd">',
      ].join('\n\n'),
      'md-',
    )
    expect(images).toEqual([
      { kind: 'local', path: 'docs/a.png' },
      {
        kind: 'remote',
        url: 'https://example.com/a.png',
        host: 'example.com',
      },
      { kind: 'blocked', scheme: 'javascript' },
      { kind: 'blocked', scheme: 'javascript' },
      { kind: 'blocked', scheme: 'data' },
      { kind: 'blocked', scheme: 'https' },
      { kind: 'blocked', scheme: 'file' },
    ])
  })

  it.each([
    ['a comment', '<!-- <img src="a.png"> -->'],
    ['a comment with a tag end', '<div><!-- > <img src="a.png"> --></div>'],
    ['a comment that does not end', '<!-- <img src="a.png">'],
    ['a script', '<script>"<img src=a.png>"</script>'],
    ['a style', '<div>\n<style><img src="a.png"></style>\n</div>'],
    ['a script in a line', 'Text <script><img src="a.png"></script> text'],
    ['a template', '<div><template><img src="a.png"></template></div>'],
    ['a text area', '<textarea>\n<img src="a.png">\n</textarea>'],
    ['a declaration', '<div><?x <img src="a.png"></div>'],
    ['a code span', 'Text `<img src="a.png">` text'],
    ['a fenced code block', '```html\n<img src="a.png">\n```'],
    ['an indented code block', 'Text\n\n    <img src="a.png">'],
    ['a tag that does not end', '<div>\n<img src="a.png"'],
    ['a quote that does not end', '<div>\n<img alt="A src="a.png">'],
  ])('does not come from %s', (_, text) => {
    expect(imagesOf(text)).toEqual([])
  })

  it('keeps an image in a code block as code', () => {
    const texts = nodesOf('```html\n<img src="a.png">\n```').map(
      ({ value }) => value,
    )
    expect(texts).toContain('<img src="a.png">\n')
  })

  it('comes after a part that a browser closes', () => {
    for (const before of [
      '<!-- x -->',
      '<!-->',
      '<script>a</script >',
      '<style></style>',
      '< b',
      '</3>',
    ])
      expect(imagesOf(`<div>${before}<img src="a.png"></div>`)).toEqual([
        image('a.png'),
      ])
  })

  it('of one block does not depend on what an earlier block left open', () => {
    expect(
      imagesOf(
        'A <script> in a sentence\n\n<img src="a.png">\n\n<div><textarea>\n\n<img src="b.png">',
      ),
    ).toEqual([image('a.png'), image('b.png')])
  })
})

describe('the size of an image of raw HTML', () => {
  it.each([
    ['width="200"', { width: 200 }],
    ['width="200px" height=100', { width: 200, height: 100 }],
    ['width="50%"', { width: '50%' }],
    ['height="40"', { height: 40 }],
    ['width="1" height="10000"', { width: 1, height: 10_000 }],
    ['width="0" height="10001"', {}],
    ['width="101%" height="50%"', {}],
    ['width="-5" height="1.5"', {}],
    ['width="calc(1px)" height="1e3"', {}],
    ['width="100vw" height=""', {}],
    ['style="width:100px"', {}],
  ])('with %s', (attributes, size) => {
    expect(imagesOf(`<img src="a.png" ${attributes}>`)).toEqual([
      image('a.png', size),
    ])
  })
})

describe('a picture of raw HTML', () => {
  const dark = '<source media="(prefers-color-scheme: dark)" srcset="dark.png">'
  const light =
    '<source media="( Prefers-Color-Scheme:light )" srcset="light.png">'
  const both = (one: string, other: string, more: object = {}) => [
    image(one, { dataScheme: 'dark', ...more }),
    image(other, { dataScheme: 'light', ...more }),
  ]

  it.each([
    [
      'has an image for each color scheme',
      `<picture>${dark}${light}<img src="a.png"></picture>`,
      both('dark.png', 'light.png'),
    ],
    [
      'takes its img for the scheme with no source',
      `<picture>${dark}<img src="a.png"></picture>`,
      both('dark.png', 'a.png'),
    ],
    [
      'keeps the size and the text alternative of its img',
      `<picture>${light}<img src="a.png" alt="" width="40"></picture>`,
      both('a.png', 'light.png', { width: 40 }),
    ],
    [
      'in a line',
      `Text <picture>${dark}<img src="a.png"></picture> text`,
      both('dark.png', 'a.png'),
    ],
    [
      'in a centered block',
      `<p align="center">\n<picture>\n${dark}\n<img src="a.png">\n</picture>\n</p>`,
      both('dark.png', 'a.png'),
    ],
    [
      'reads the first source of a scheme and its first address',
      '<picture><source media="(prefers-color-scheme: dark)" srcset=" one.png, two.png 2x"><source media="(prefers-color-scheme: dark)" srcset="three.png"><img src="a.png"></picture>',
      both('one.png', 'a.png'),
    ],
    [
      'does not read another source',
      '<picture><source srcset="wide.png" media="(min-width: 800px)"><source type="image/webp" srcset="a.webp"><source media="(prefers-color-scheme: dark)"><img src="a.png"></picture>',
      [image('a.png')],
    ],
    [
      'gives its sources to one img only',
      `<div><picture>${dark}<img src="a.png"> <img src="b.png"></div>`,
      [...both('dark.png', 'a.png'), image('b.png')],
    ],
    [
      'with no img shows nothing',
      `<picture>${dark}</picture>\n<img src="a.png">`,
      [image('a.png')],
    ],
    [
      'has no source outside it',
      `<div>${dark}<img src="a.png"></div>`,
      [image('a.png')],
    ],
  ])('%s', (_, text, images) => {
    expect(imagesOf(text)).toEqual(images)
  })

  it('gives each of its addresses to the permission of remote images', () => {
    const { images } = parseMarkdown(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="https://one.example/a.png"><img src="https://two.example/a.png"></picture>',
      'md-',
    )
    expect(images).toMatchObject([
      { kind: 'remote', host: 'one.example' },
      { kind: 'remote', host: 'two.example' },
    ])
  })
})

it('keeps no other part of the raw HTML', () => {
  const nodes = nodesOf(
    '<div onclick="a()"><b>text</b><img src="a.png"><script>b()</script></div>\n\nA <i>word</i>',
  )
  expect(nodes.some(({ type }) => type === 'raw' || type === 'html')).toBe(
    false,
  )
  expect(nodes.flatMap(({ tagName }) => (tagName ? [tagName] : []))).toEqual([
    'p',
    'img',
    'p',
  ])
})

// A quadratic read of 1 MB takes minutes, so the limit is far from both.
it.each([
  ['open tags', '<img '],
  ['tag starts', '<'],
  ['open comments', '<!--'],
  ['open scripts', '<script>'],
  ['quotes', '<img a="'],
  ['both quotes', `<img a="' b='" `],
  ['spaces in a tag', '<img' + ' '.repeat(5000) + 'a'],
  ['commas in a srcset', `<picture><source srcset="a${','.repeat(5000)}b">`],
  ['references', '<img src="&#1;&amp&a'],
  ['images', '<img src="a.png">'],
])('reads 1 MB of %s in linear time', (_, part) => {
  const text = `<div>${part.repeat(Math.ceil(1_000_000 / part.length))}`
  const start = performance.now()
  parseMarkdown(text, 'md-')
  parseMarkdown(
    `<div><img alt="${text.replaceAll('"', '')}" src="a.png">`,
    'md-',
  )
  expect(performance.now() - start).toBeLessThan(4000)
})
