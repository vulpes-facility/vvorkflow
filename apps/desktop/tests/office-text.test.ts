import { describe, expect, it } from 'vitest'
import {
  hiddenWordRuns,
  wordPageText,
} from '@/pages/workbench/ui/file/office-text'

const run = (text: string, sourceRunIndex: number, y = 72, path = [0]) => ({
  source: { story: 'body' as const, storyInstance: 'body', path },
  text,
  sourceRunIndex,
  y,
})

describe('Word page text', () => {
  it('keeps line breaks, blank lines and empty tab runs from a Word paragraph', () => {
    expect(
      wordPageText([
        run('첫줄', 0),
        run('둘째줄', 2, 97),
        run('끝', 5, 138),
        run('이름', 0, 176, [1]),
        { ...run('', 1, 176, [1]), inlineContent: 'tab' },
        run('금액', 2, 176, [1]),
        { ...run('', 3, 176, [1]), inlineContent: 'tab' },
        { ...run('', 4, 176, [1]), inlineContent: 'tab' },
        run('수량', 5, 176, [1]),
      ]),
    ).toBe('첫줄\n둘째줄\n\n끝\n이름\t금액\t\t수량')
  })

  it('keeps words together across fonts, soft wraps and discretionary hyphens', () => {
    expect(
      wordPageText([
        run('1', 0),
        run('분', 1),
        run('기', 2, 97),
        run('2027', 2, 97),
        run('년', 4, 97),
        { ...run('-', 5, 97), optionalHyphenGlyph: true },
        run('문장', 6, 122),
        run('', 7, 122),
        run('입니다', 8, 147),
      ]),
    ).toBe('1분기2027년문장입니다')
  })

  it('separates cells and repeated stories independently of the run numbers', () => {
    const first = run('서울', 0, 96, [4, 0, 0, 0])
    const second = run('제주', 0, 96, [4, 0, 1, 0])
    expect(
      wordPageText([
        first,
        run('매출', 2, 120, [4, 0, 0, 0]),
        second,
        {
          ...second,
          text: '부산',
          source: { ...second.source, storyInstance: 'other' },
        },
      ]),
    ).toBe('서울\n매출\n제주\n부산')
  })

  it('subtracts only deleted and moved-away runs from the same paragraph', () => {
    const { source } = run('첫', 0)
    const hidden = hiddenWordRuns(
      [{ kind: 'deletion' }, { kind: 'moveFrom' }, { kind: 'insertion' }],
      [
        { revisionIndex: 0, source, startRunIndex: 1, endRunIndex: 3 },
        { revisionIndex: 1, source, startRunIndex: 3, endRunIndex: 4 },
        { revisionIndex: 2, source, startRunIndex: 5, endRunIndex: 6 },
      ],
    )
    expect(
      wordPageText(
        [run('첫', 0), run('단어', 4, 97), run('셋', 6, 120)],
        hidden,
      ),
    ).toBe('첫단어\n셋')
    expect(
      wordPageText([run('셀', 0, 72, [2]), run('다음', 2, 97, [2])], hidden),
    ).toBe('셀\n다음')
    const other = { ...source, storyInstance: 'other' }
    expect(
      wordPageText(
        [
          { ...run('다른', 0), source: other },
          { ...run('이야기', 2, 97), source: other },
        ],
        hidden,
      ),
    ).toBe('다른\n이야기')
  })

  it('keeps a real break before, after or between deletions', () => {
    const { source } = run('', 0)
    for (const indices of [[1], [2], [1, 3]]) {
      const hidden = hiddenWordRuns(
        [{ kind: 'deletion' }],
        indices.map((index) => ({
          revisionIndex: 0,
          source,
          startRunIndex: index,
          endRunIndex: index + 1,
        })),
      )
      expect(
        wordPageText(
          [run('위', 0), run('아래', indices.length + 2, 100)],
          hidden,
        ),
      ).toBe('위\n아래')
    }
  })

  it('keeps the paragraph fallback and bounds output for a large gap', () => {
    expect(
      wordPageText([
        { text: '하', paragraphId: 'a', y: 5 },
        { text: '나', paragraphId: 'a', y: 10 },
        run('두', 0),
        run('셋', 1_000_000, 90),
      ]),
    ).toBe('하나\n두\n\n셋')
  })
})
