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

/** A derivation of `lines` rows, each with 23 macros of the library. */
const derivation = (lines: number, name = 'aligned', end = '') => {
  const row = R`x &\implies y = a_1 + \dots + a_n \iff z \neq 0${end}`
  return R`\begin{${name}}${Array(lines)
    .fill(row)
    .join(R`\\`)}\end{${name}}`
}

/** The refusal of a formula with a macro of its own that expands too much. */
const ownLimit = [
  'limit',
  'The macros of the formula expand too many times. Look for a macro that uses itself, or use fewer macros.',
]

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
    // The library writes its own arrow with this space.
    R`\let\;=\iff\iff`,
    R`\edef\a{xxxxxxxx}\edef\b{\a\a\a\a\a\a\a\a}\edef\c{\b\b\b\b\b\b\b\b}\c`,
  ])('ends a macro that grows: %s', (source) => {
    expect(refusal(source)).toEqual(ownLimit)
  })

  it('shows a long derivation with the macros of the library', () => {
    for (const lines of [14, 20, 60])
      expect(refusal(derivation(lines))).toBe('mathml')
    // A tag and the end of a row store a macro of the library itself.
    for (const end of [R`\tag{1}`, R`\nonumber`])
      expect(refusal(derivation(20, 'align', end))).toBe('mathml')
    expect(refusal(R`\begin{matrix}${derivation(20)}\cr x\end{matrix}`)).toBe(
      'mathml',
    )
    expect(refusal(R`\iff `.repeat(700))).toEqual([
      'limit',
      'The formula has too many parts. Divide it into smaller formulas.',
    ])
  })

  it.each([
    R`\def\a{x}`,
    R`\gdef\a{x}`,
    R`\edef\a{x}`,
    R`\xdef\a{x}`,
    R`\long\def\a{x}`,
    R`\global\def\a{x}`,
    R`\newcommand{\a}{x}`,
    R`\renewcommand{\R}{x}`,
    R`\providecommand{\a}{x}`,
    R`\let\a=x`,
    R`\let\a=\iff`,
    R`\let\cr=\iff`,
    R`\global\let\a=\iff`,
    R`\futurelet\a\relax x`,
    R`\def @{x}`,
    R`\def|{x}`,
    // The names that the library uses for itself.
    R`\def\df@tag{x}`,
    R`\let\@eqnsw=\iff`,
    R`\Set{x|y}`,
  ])('stops earlier with a macro of the source: %s', (definition) => {
    expect(refusal(definition + derivation(8))).toBe('mathml')
    expect(refusal(definition + derivation(14))).toEqual(ownLimit)
    // The macro counts for the text before it too.
    expect(refusal(derivation(14) + definition)).toEqual(ownLimit)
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
