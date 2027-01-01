import { describe, expect, it } from 'vitest'
import { renderDot } from '../src/shared/markdown/blocks/dot'
import { diagramPicture } from '../src/shared/markdown/markdown-preview/diagram/diagram-picture'

const render = (source: string) =>
  renderDot({ kind: 'dot', source, colors: { dark: false } })

/** Inspect what remains after the same SVG check as in the WebView. */
function draw(source: string) {
  const answer = render(source)
  if (answer.kind !== 'svg') throw new Error(JSON.stringify(answer))
  const picture = diagramPicture(answer.markup)!
  expect(picture).toBeDefined()
  const markup = decodeURIComponent(picture.url)
  expect(markup).not.toMatch(/NaN|Infinity|undefined/)
  return { ...picture, markup }
}

describe('DOT diagrams', () => {
  it('keeps the pairs of a group and the steps of a chain', () => {
    const { title, markup } = draw('digraph Build { {a b} -> {c d} -> e; f }')
    expect(title).toBe('Build')
    expect(markup.match(/<ellipse /g)).toHaveLength(6)
    expect(markup.match(/<polyline /g)).toHaveLength(6)
    expect(markup.match(/<polygon /g)).toHaveLength(6)
  })

  it('keeps loops, parallel edges, cycles and both arrow tips', () => {
    const { markup } = draw(
      'digraph { a -> a; a -> b [dir=both]; a -> b [dir=none]; b -> a [dir=back] }',
    )
    expect(markup.match(/<polyline /g)).toHaveLength(4)
    expect(markup.match(/<polygon /g)).toHaveLength(4)
  })

  it.each(['LR', 'RL', 'TB', 'BT'])(
    'connects both ends of each loop and fits its label in %s',
    (dir) => {
      const label = 'Review the next release with a very long label'
      const { markup } = draw(
        `digraph { rankdir=${dir}; a -> a; a -> a [label="${label}"] }`,
      )
      const [, cx, cy, rx, ry] = markup
        .match(
          /<ellipse cx="([\d.]+)" cy="([\d.]+)" rx="([\d.]+)" ry="([\d.]+)"/,
        )!
        .map(Number)
      const loops = [...markup.matchAll(/<polyline [^>]*points="([^"]+)"/g)]
      expect(loops).toHaveLength(2)
      for (const [, line] of loops) {
        const points = line!.split(' ')
        expect(points[0]).not.toBe(points.at(-1))
        for (const point of [points[0]!, points.at(-1)!]) {
          const [x, y] = point.split(',').map(Number)
          const distance = Math.hypot((x! - cx!) / rx!, (y! - cy!) / ry!)
          expect(distance).toBeCloseTo(1, 1)
        }
        expect(markup).toContain(`<polygon points="${points.at(-1)} `)
      }
      const [, width, height] = markup
        .match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)!
        .map(Number)
      const [, x, y, w, h] = markup
        .match(
          /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/,
        )!
        .map(Number)
      expect(x! + w!).toBeLessThanOrEqual(width!)
      expect(y! + h!).toBeLessThanOrEqual(height!)
      expect(markup).toContain(`>${label}</text>`)
    },
  )

  it('updates a strict edge, keeps its defaults and checks the direction', () => {
    const { markup } = draw(
      'strict graph { a -- b [label=one]; b -- a [label=two] }',
    )
    expect(markup.match(/<polyline /g)).toHaveLength(1)
    expect(markup).not.toMatch(/<polygon |<text[^>]*>one</)
    expect(markup).toContain('>two</text>')
    const strict = draw(
      'strict digraph {edge [dir=both]; a -> b; edge [dir=none]; a -> b [label=again]; b -> a}',
    )
    expect(strict.markup.match(/<polyline /g)).toHaveLength(2)
    expect(strict.markup.match(/<polygon /g)).toHaveLength(2)
  })

  it.each(['LR', 'RL', 'TB', 'BT'])(
    'places the ends in order for %s',
    (dir) => {
      const { markup } = draw(`digraph { rankdir=${dir}; a -> b }`)
      const matches = [
        ...markup.matchAll(/<ellipse cx="([\d.]+)" cy="([\d.]+)"/g),
      ]
      expect(matches).toHaveLength(2)
      const axis = dir === 'LR' || dir === 'RL' ? 1 : 2
      const delta = Number(matches[1]![axis]) - Number(matches[0]![axis])
      expect(Math.sign(delta)).toBe(dir === 'LR' || dir === 'TB' ? 1 : -1)
    },
  )

  it('sets defaults in order and preserves quotes, line breaks, wide text and names as text', () => {
    const { markup, title } = draw(
      String.raw`digraph { graph [label="검토 & 출판"]; node [shape=box]; "__proto__" [label="\N\n\"확인\""]; node [shape=diamond]; constructor; "가 나" [shape=circle]; "__proto__" -> constructor [label="Review"] }`,
    )
    expect(title).toBe('검토 & 출판')
    expect(markup).toContain('>__proto__</text>')
    expect(markup).toContain('>"확인"</text>')
    expect(markup).toContain('>constructor</text>')
    expect(markup).toContain('>가 나</text>')
    expect(markup).toContain('>Review</text>')
    expect(markup).toContain('<rect ')
    expect(markup).toContain('<polygon ')
    expect(markup).toContain('<ellipse ')
  })

  it('does not give document styles, links or elements to the SVG writer', () => {
    const { markup } = draw(
      'graph { a [label="<draft> & file", href="https://example.org/", color="magenta", style="dashed", fontname="Example"] }',
    )
    expect(markup).toContain('&lt;draft&gt; &amp; file')
    expect(markup).not.toMatch(/example\.org|magenta|dashed|Example|<draft>/)
  })

  it('keeps spaces in a quoted label and gives an unnamed graph a name', () => {
    const { title, markup } = draw('graph { a [label="  left    right  "] }')
    expect(title).toBe('DOT graph')
    expect(markup).toContain('xml:space="preserve"')
    expect(markup).toContain(
      '> &#160;left &#160;&#160;&#160;right &#160;</text>',
    )
  })

  it.each([
    'graph {}',
    'digraph { a -- b }',
    'digraph { a -> }',
    'graph { node [shape=record]; a }',
    'digraph { a -> b [dir=elsewhere] }',
    'graph { rankdir=other; x }',
    'graph { subgraph cluster_a { a } }',
    'digraph { a:n -> b }',
    'graph { a [label=<html>] }',
    'graph { a [image="file.png"] }',
    'graph { a [shapefile="file.svg"] }',
  ])('keeps the source and a reason for %s', (source) => {
    expect(render(source)).toMatchObject({
      kind: 'problem',
      reason: 'source',
      message: expect.any(String),
    })
  })

  it('permits the boundary and checks the size before layout', () => {
    const identifiers = Array.from({ length: 80 }, (_, i) => `n${i}`).join(';')
    draw(`graph { ${identifiers} }`)
    draw('graph { n }'.padEnd(16384))
    draw(`graph { a [label="${'x'.repeat(160)}"] }`)
    draw(`strict graph { ${'a -- b;'.repeat(128)} }`)
    for (const source of [
      `graph { ${identifiers}; other }`,
      'graph { n }'.padEnd(16385),
      `graph { a [label="${'x'.repeat(161)}"] }`,
      `graph { "${'x'.repeat(161)}" }`,
      String.raw`graph { a [label="a\nb\nc\nd\ne"] }`,
      `graph { "${'a'.repeat(160)}" [label="\\N\\N"] }`,
      `strict graph { ${'a -- b;'.repeat(129)} }`,
      `strict graph { { ${'a '.repeat(13)} } -- { ${'b '.repeat(10)} } }`,
    ])
      expect(render(source)).toMatchObject({ kind: 'problem', reason: 'limit' })
  })
})
