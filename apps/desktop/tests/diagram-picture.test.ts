import { describe, expect, it } from 'vitest'
import { DRAWING_LIMITS } from '../src/shared/markdown/blocks/drawing-limits'
import { diagramPicture } from '../src/shared/markdown/markdown-preview/diagram/diagram-picture'
import { pathLength } from '../src/shared/markdown/markdown-preview/diagram/path-length'

/** An SVG text as the library writes it. */
const svg = (content: string, viewBox = '0 0 200 100') =>
  `<svg xmlns="http://www.w3.org/2000/svg" class="mermaid" viewBox="${viewBox}" width="100%" role="img" style="max-width:200px" font-size="14">${content}</svg>`

/** The SVG text of the picture; undefined for a refused one. */
const shown = (content: string, viewBox?: string) => {
  const url = diagramPicture(svg(content, viewBox))?.url
  return url && decodeURIComponent(url.replace('data:image/svg+xml,', ''))
}
const inside = (content: string) =>
  shown(content)
    ?.replace(/^<svg[^>]*>/, '')
    .replace(/<\/svg>$/, '')

describe('the picture of a diagram', () => {
  it('keeps the shapes and the text, and gives the picture the size of its box', () => {
    expect(shown('<g id="a"><rect x="1" y="2" fill="#fff"/></g>')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="200" font-size="14" height="100"><g id="a"><rect x="1" y="2" fill="#fff"/></g></svg>',
    )
    expect(inside('<text x="1">a &lt;b&gt; 한글 &amp; ]]</text>')).toBe(
      '<text x="1">a &lt;b&gt; 한글 &amp; ]]</text>',
    )
  })

  it('makes a very large picture smaller', () => {
    expect(diagramPicture(svg('', '-10 -5 80000 400'))).toMatchObject({
      width: 8000,
      height: 40,
    })
    for (const box of ['0 0 0 10', '0 0 -5 10', '0 0', '', '0 0 a b'])
      expect(diagramPicture(svg('', box)), box).toBeUndefined()
  })

  it('takes the title of the document as text', () => {
    const title =
      '<title id="d">The &lt;big&gt; &quot;plan&quot; &amp;lt;</title>'
    expect(diagramPicture(svg(title))?.title).toBe('The <big> "plan" &lt;')
    expect(diagramPicture(svg('<g/>'))?.title).toBeUndefined()
  })

  it('drops links, movements, styles, handlers and names of the library', () => {
    expect(
      inside('<a href="https://evil.example" target="_blank"><g/></a>'),
    ).toBe('<g><g/></g>')
    expect(
      inside(
        '<path d="M0,0"><animate attributeName="opacity" dur="1"/></path>',
      ),
    ).toBe('<path d="M0,0"></path>')
    expect(
      inside(
        '<g class="x" style="filter:blur(9px)" filter="url(#a)" onclick="x()" data-id="1" mask="url(#b)" fill="red"/>',
      ),
    ).toBe('<g fill="red"/>')
  })

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['an image', '<image href="https://evil.example/a.png"/>'],
    ['a copy of an element', '<use href="#a"/>'],
    ['a style sheet', '<style>*{}</style>'],
    ['HTML', '<foreignObject><p/></foreignObject>'],
    ['a filter', '<filter id="a"/>'],
    ['a picture in the picture', '<svg viewBox="0 0 1 1"/>'],
    ['another namespace', '<x:script/>'],
    ['a comment', '<!-- x -->'],
    ['raw characters', '<![CDATA[<script/>]]>'],
    ['an instruction', '<?xml-stylesheet href="https://evil.example"?>'],
    ['a type', '<!DOCTYPE svg [<!ENTITY a "a">]>'],
    ['an attribute with no quotes', '<g fill=red/>'],
    ['a tag in an attribute', '<g fill="<script>"/>'],
    ['an open tag', '<g'],
    ['a group with no end', '<g>'],
    ['an end with no group', '</g>'],
    ['a half of a character', '<text>\ud800</text>'],
  ])('refuses %s', (_, content) => {
    expect(diagramPicture(svg(content))).toBeUndefined()
  })

  it('refuses a text that is not an SVG text, and a text over the limits', () => {
    for (const text of ['', 'x', '<g/>', ` ${svg('')}`, '<svg/>'])
      expect(diagramPicture(text), text).toBeUndefined()
    const deep = (count: number) => '<g>'.repeat(count) + '</g>'.repeat(count)
    expect(diagramPicture(svg(deep(100)))).toBeDefined()
    expect(diagramPicture(svg(deep(DRAWING_LIMITS.elements)))).toBeUndefined()
    const long = `<text>${'x'.repeat(DRAWING_LIMITS.picture)}</text>`
    expect(diagramPicture(svg(long))).toBeUndefined()
  })

  it('refuses dashes and lines that would stop the window', () => {
    const line = (style: string) =>
      `<line x1="0" y1="0" x2="100" y2="0" ${style}/>`
    expect(inside(line('stroke-dasharray="3, 3"'))).toContain('3, 3')
    expect(inside(line('stroke-dasharray="0"'))).toBeDefined()
    expect(inside(line('stroke-dasharray="0.0001 0.0001"'))).toBeUndefined()
    const many = '<path d="M0,0L9000,0L0,0" stroke-dasharray="1 1"/>'
    expect(inside(many)).toBeDefined()
    expect(inside(many.repeat(20))).toBeUndefined()
    expect(inside('<g stroke-width="5000px"/>'.repeat(9))).toBe(
      '<g/>'.repeat(9),
    )
    expect(inside(line('stroke-width="5000px"'))).toBeDefined()
    expect(inside(line('stroke-width="5000px"').repeat(20))).toBeUndefined()
    // A length that depends on something else has no known size.
    expect(inside(line('stroke-width="90%" stroke-dasharray="1em"'))).toBe(
      line('').replace(' />', '/>'),
    )
  })
})

describe('the length of a path', () => {
  it.each([
    ['M0,0L10,0L10,10', 20],
    ['M0,0 10,0 10,10', 20],
    ['m5,5l10,0l0,10z', 40],
    ['M0,0H10V10h-10v-10', 40],
    ['M0,0C0,10,10,10,10,0', 30],
    ['M0,0c0,10,10,10,10,0s10,-10,10,0', 60],
    ['M0,0Q5,5,10,0', 20],
    ['M0,0A5,5,0,0,1,10,0', 45],
    ['M-1.5e1,0L.5.5', 16],
  ])('of %s is at most %d', (path, length) => {
    expect(pathLength(path)).toBeCloseTo(length)
  })

  it('is not known for a path that is not right', () => {
    for (const path of ['M0', 'M0,0L1', 'M0,0B1,1', 'M0,0Z5'])
      expect(pathLength(path), path).toBeNaN()
  })
})
