import { describe, expect, it } from 'vitest'
import { echoes, exact, matchKeys, type Sent } from '../e2e-app/perf/echo'

// The keys of S4b and S4c against the characters that the generator read
// (docs/conventions/performance.md, S4b).

const sent: Sent[] = [
  { at: 1000, text: 'a' },
  { at: 1500, text: 'b' },
  { at: 2000, text: 'c' },
]

/** The titles of the echoes: the count of the characters read, at a time. */
const titles = (times: number[]): [number, string][] =>
  times.map((at, index) => [at, `vvperf flood k=${index + 1}@${at}`])

describe('the keys and their echoes', () => {
  it('give each key the echo of its own character', () => {
    const matched = matchKeys(sent, 'abc')
    expect(matched.errors).toEqual({
      ok: 3,
      lost: 0,
      repeated: 0,
      latin: 0,
      other: 0,
    })
    expect(exact(matched)).toBe(true)
    expect(echoes(sent, matched, titles([1020, 1520, 2020]))).toEqual([
      20, 20, 20,
    ])
  })

  it('skip a repeated character, so the keys after it keep their echoes', () => {
    const matched = matchKeys(sent, 'aabc')
    expect(matched.errors).toMatchObject({ ok: 3, repeated: 1, other: 0 })
    expect(exact(matched)).toBe(false)
    expect(echoes(sent, matched, titles([1020, 1030, 1520, 2020]))).toEqual([
      20, 20, 20,
    ])
  })

  it('give a lost key no echo, and the keys after it their own', () => {
    const matched = matchKeys(sent, 'bc')
    expect(matched.errors).toMatchObject({ ok: 2, lost: 1, other: 0 })
    expect(echoes(sent, matched, titles([1520, 2020]))).toEqual([NaN, 20, 20])
  })

  it('count an extra character once, and no key after it as lost', () => {
    expect(matchKeys(sent, 'a!bc').errors).toEqual({
      ok: 3,
      lost: 0,
      repeated: 0,
      latin: 0,
      other: 1,
    })
    expect(matchKeys(sent, 'abc!!').errors).toMatchObject({ ok: 3, other: 2 })
    // The same letter twice is two keys, not a repeat.
    const twice: Sent[] = [
      { at: 0, text: 'a' },
      { at: 500, text: 'a' },
    ]
    expect(matchKeys(twice, 'aa').errors).toMatchObject({ ok: 2, repeated: 0 })
    expect(matchKeys(twice, 'aaa').errors).toMatchObject({ ok: 2, repeated: 1 })
  })

  it('count the Latin letters of a syllable, which has no echo of its own', () => {
    const keys: Sent[] = [
      { at: 1000, text: 'a' },
      { at: 1500, text: '한', latin: 'gks' },
      { at: 2000, text: 'b' },
    ]
    const matched = matchKeys(keys, 'agksb')
    expect(matched.errors).toMatchObject({ ok: 2, latin: 1, other: 0 })
    expect(
      echoes(keys, matched, titles([1010, 1510, 1511, 1512, 2010])),
    ).toEqual([10, NaN, 10])
    expect(matchKeys(keys, 'a한b').errors).toMatchObject({ ok: 3, latin: 0 })
  })
})
