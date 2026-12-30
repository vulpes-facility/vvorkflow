import { describe, expect, it } from 'vitest'
import { renderMath } from '../src/shared/markdown/blocks/math'

const render = (source: string) =>
  renderMath({ kind: 'math', source, display: true })
const R = String.raw

/** The refusal of a formula: the reason and the message. */
function refusal(source: string) {
  const answer = render(source)
  return answer.kind === 'problem'
    ? [answer.reason, 'message' in answer ? answer.message : undefined]
    : answer.kind
}

describe('a formula in the worker', () => {
  it('is MathML with its weight', () => {
    const answer = render(R`\frac{a}{b}`)
    expect(answer).toMatchObject({ kind: 'mathml', weight: 10 })
    expect(answer).toHaveProperty(
      'markup',
      expect.stringContaining('<mfrac><mi>a</mi><mi>b</mi></mfrac>'),
    )
  })

  it('takes the macros of its own source, and gives them to no other one', () => {
    expect(
      render(
        R`\newcommand{\norm}[1]{\lVert #1 \rVert}\def\R{\mathbb R}\let\d=\partial \norm{x} \in \R \d`,
      ).kind,
    ).toBe('mathml')
    expect(refusal(R`\norm{x}`)).toEqual([
      'source',
      expect.stringMatching(/^Undefined control sequence: \\norm/),
    ])
  })

  it.each([
    ['x'.repeat(5_001), 'The formula has more than 5000 characters.'],
    [R`\def\a{${'x'.repeat(151)}}\a`, R`The macro \a has too many parts.`],
    [
      R`\def\a#1{\b{#1#1}}\def\b#1{\a{#1}}\a{x}`,
      R`The macro \a uses the parameter #1 more than one time.`,
    ],
    [
      R`\newcommand{\a}[2]{#2#1#2}\a{x}{y}`,
      R`The macro \a uses the parameter #2 more than one time.`,
    ],
    [
      R`\def\a#1{\def\b##1{##1##1}#1}\a{\b x}`,
      R`The macro \b uses the parameter #1 more than one time.`,
    ],
    [
      '{'.repeat(2_400) + 'x' + '}'.repeat(2_400),
      'The formula has too many parts.',
    ],
    [
      R`\begin{matrix}${R`x&`.repeat(600)}\end{matrix}`,
      'The formula has too many parts.',
    ],
  ])('stops at a limit: %#', (source, message) => {
    expect(refusal(source)).toEqual(['limit', message])
  })

  it.each([
    R`\def\a{\a\a}\a`,
    R`\def\a#1{\a{#1x}}\a{x}`,
    R`\edef\a{xxxxxxxx}\edef\b{\a\a\a\a\a\a\a\a}\edef\c{\b\b\b\b\b\b\b\b}\c`,
  ])('ends a macro that grows: %s', (source) => {
    expect(refusal(source)).toEqual([
      'source',
      expect.stringMatching(/^Too many expansions/),
    ])
  })

  it('follows no link and loads nothing', () => {
    for (const source of [
      R`\href{https://example.com/a}{x}`,
      R`\url{https://example.com/b}`,
      R`\includegraphics{https://example.com/c.png}`,
      R`\htmlData{owned=1}{x}`,
    ]) {
      const answer = render(source)
      expect(answer.kind === 'mathml' ? answer.markup : '').not.toMatch(
        /href=|src=|data-|<img/,
      )
    }
  })
})
