import { describe, expect, it } from 'vitest'
import { wordPageText } from '@/pages/workbench/ui/file/office-text'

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
