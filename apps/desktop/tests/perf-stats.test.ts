import { describe, expect, it } from 'vitest'
import { summarize } from '../e2e-app/perf/stats'

// The statistics of the performance baseline (docs/conventions/performance.md).
describe('the statistics of the performance baseline', () => {
  it('gives the median, the range, the 90th percentile and the variation', () => {
    const stats = summarize([5, 1, 4, 2, 3])!
    expect(stats).toMatchObject({ n: 5, median: 3, min: 1, max: 5, mean: 3 })
    expect(stats.p90).toBeCloseTo(4.6)
    expect(stats.stdev).toBeCloseTo(Math.sqrt(2.5))
    expect(stats.cv).toBeCloseTo(Math.sqrt(2.5) / 3)
  })

  it('takes the middle of two for an even count, and no variation for one', () => {
    expect(summarize([1, 2, 3, 4])!.median).toBe(2.5)
    expect(summarize([7])).toMatchObject({
      n: 1,
      median: 7,
      p90: 7,
      stdev: 0,
      cv: 0,
    })
    expect(summarize([])).toBeUndefined()
  })
})
