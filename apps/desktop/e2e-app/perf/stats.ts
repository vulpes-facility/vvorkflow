// The statistics of the samples of the performance baseline
// (docs/conventions/performance.md).

export interface Stats {
  n: number
  median: number
  min: number
  max: number
  /** The 90th percentile, by linear interpolation between ranks. */
  p90: number
  mean: number
  /** The sample standard deviation. */
  stdev: number
  /** The coefficient of variation: `stdev / mean`, or 0 for one sample. */
  cv: number
}

/** The value at `rank` (0 to 1) of sorted samples, between two neighbours. */
function quantile(sorted: number[], rank: number): number {
  const at = (sorted.length - 1) * rank
  const low = Math.floor(at)
  const high = Math.ceil(at)
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low)
}

/** The statistics of `samples`, or undefined for none. */
export function summarize(samples: readonly number[]): Stats | undefined {
  if (samples.length === 0) return undefined
  const sorted = samples.toSorted((a, b) => a - b)
  const n = sorted.length
  const mean = sorted.reduce((sum, value) => sum + value, 0) / n
  const stdev =
    n > 1
      ? Math.sqrt(
          sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1),
        )
      : 0
  return {
    n,
    median: quantile(sorted, 0.5),
    min: sorted[0],
    max: sorted[n - 1],
    p90: quantile(sorted, 0.9),
    mean,
    stdev,
    cv: mean ? stdev / mean : 0,
  }
}
