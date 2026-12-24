import { Change, diff } from '@codemirror/merge'

/**
 * The most line edits that the diff of Myers looks for in a part with no
 * anchor before it takes the whole part as one change.
 */
const MAX_LINE_EDITS = 1_000

/**
 * The most steps that the diff of lines takes for one diff: each line that
 * the patience diff reads for its anchors, and each diagonal and each line of
 * a snake of the diff of Myers. A count, and not a clock, so that a text gives
 * the same diff on each device. After it, each part that is left is one
 * change of whole lines, so the diff of any text ends in a time that its size
 * sets.
 */
export const MAX_LINE_WORK = 2_000_000

/** The steps that the diff of lines can still take (`MAX_LINE_WORK`). */
export interface LineWork {
  left: number
}

/**
 * The most characters of the shorter side of a hunk that the diff of
 * characters takes. The diff of `@codemirror/merge`, with its scan limit of
 * 500, gives up on a longer range that it cannot split, so a longer hunk is
 * one change of whole lines.
 */
export const MAX_HUNK = 16_000

/** The scan limit of the diff of characters, which the views use by default. */
const SCAN_LIMIT = 500

/**
 * The lines of `text`, each with its line break, as numbers that stand for
 * their texts in `ids`, and the offset of the start of each line, with the
 * end of the text after the last one.
 */
function lines(text: string, ids: Map<string, number>) {
  const numbers: number[] = []
  const starts: number[] = [0]
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start)
    const next = end < 0 ? text.length : end + 1
    const line = text.slice(start, next)
    let id = ids.get(line)
    if (id === undefined) ids.set(line, (id = ids.size))
    numbers.push(id)
    starts.push(next)
    start = next
  }
  return { numbers: Int32Array.from(numbers), starts }
}

/** A range of lines of A and of B: the lines that differ, or a part to diff. */
type Range = [fromA: number, toA: number, fromB: number, toB: number]

/**
 * The middle of the shortest edit script of the lines in `range`, by the
 * algorithm of Myers ("An O(ND) Difference Algorithm and Its Variations",
 * 1986) from both ends, in space for its steps only: a point where the range
 * splits in two ranges to diff. Returns none when the range needs more than
 * `MAX_LINE_EDITS` edits, has no line in common, or spends the steps that
 * are left in `work`.
 */
function middle(
  a: Int32Array,
  b: Int32Array,
  [fromA, toA, fromB, toB]: Range,
  work: LineWork,
): [number, number] | undefined {
  const n = toA - fromA
  const m = toB - fromB
  // The steps from each end, and the diagonals that they reach.
  const limit = Math.min(Math.ceil((n + m) / 2), Math.ceil(MAX_LINE_EDITS / 2))
  const offset = limit
  const forward = new Int32Array(2 * limit + 2).fill(-1)
  const backward = new Int32Array(2 * limit + 2).fill(-1)
  forward[offset + 1] = 0
  backward[offset + 1] = 0
  const delta = n - m
  const odd = delta % 2 !== 0
  // The diagonals at each end that left the grid, which the next steps skip.
  let [forwardStart, forwardEnd, backwardStart, backwardEnd] = [0, 0, 0, 0]
  for (let d = 0; d < limit; d++) {
    for (let k = -d + forwardStart; k <= d - forwardEnd; k += 2) {
      if (work.left <= 0) return undefined
      const at = offset + k
      let x =
        k === -d || (k !== d && forward[at - 1]! < forward[at + 1]!)
          ? forward[at + 1]!
          : forward[at - 1]! + 1
      let y = x - k
      const start = x
      while (x < n && y < m && a[fromA + x] === b[fromB + y]) {
        x++
        y++
      }
      work.left -= 1 + x - start
      forward[at] = x
      if (x > n) forwardEnd += 2
      else if (y > m) forwardStart += 2
      else if (odd) {
        const back = backward[offset + delta - k]
        if (back !== undefined && back !== -1 && x >= n - back)
          return [fromA + x, fromB + y]
      }
    }
    for (let k = -d + backwardStart; k <= d - backwardEnd; k += 2) {
      if (work.left <= 0) return undefined
      const at = offset + k
      let x =
        k === -d || (k !== d && backward[at - 1]! < backward[at + 1]!)
          ? backward[at + 1]!
          : backward[at - 1]! + 1
      let y = x - k
      const start = x
      while (x < n && y < m && a[toA - x - 1] === b[toB - y - 1]) {
        x++
        y++
      }
      work.left -= 1 + x - start
      backward[at] = x
      if (x > n) backwardEnd += 2
      else if (y > m) backwardStart += 2
      else if (!odd) {
        // The point that this end reached, which the forward steps passed
        // on the same diagonal.
        const ahead = forward[offset + delta - k]
        if (ahead !== undefined && ahead !== -1 && ahead >= n - x)
          return [toA - x, toB - y]
      }
    }
  }
  return undefined
}

/**
 * The lines that come once in each side of `range` and keep their order:
 * the longest increasing run of them (patience sorting), as pairs of the
 * line in A and the line in B. They are the anchors of the patience diff,
 * between which the parts of the range differ.
 */
function anchors(
  a: Int32Array,
  b: Int32Array,
  [fromA, toA, fromB, toB]: Range,
): [number, number][] {
  // The line of each text in a side, or -1 for a text that comes again.
  const once = (lines: Int32Array, from: number, to: number) => {
    const at = new Map<number, number>()
    for (let line = from; line < to; line++)
      at.set(lines[line]!, at.has(lines[line]!) ? -1 : line)
    return at
  }
  const inA = once(a, fromA, toA)
  const inB = once(b, fromB, toB)
  const pairs: [number, number][] = []
  for (const [text, lineA] of inA) {
    const lineB = inB.get(text)
    if (lineA >= 0 && lineB !== undefined && lineB >= 0)
      pairs.push([lineA, lineB])
  }
  pairs.sort((x, y) => x[0] - y[0])
  // The ends of the piles, and the pair before each pair in its run.
  const tops: number[] = []
  const before: number[] = []
  for (let pair = 0; pair < pairs.length; pair++) {
    const lineB = pairs[pair]![1]
    let [low, high] = [0, tops.length]
    while (low < high) {
      const mid = (low + high) >> 1
      if (pairs[tops[mid]!]![1] < lineB) low = mid + 1
      else high = mid
    }
    before[pair] = low > 0 ? tops[low - 1]! : -1
    tops[low] = pair
  }
  const run: [number, number][] = []
  for (let pair = tops.at(-1) ?? -1; pair >= 0; pair = before[pair]!)
    run.push(pairs[pair]!)
  return run.reverse()
}

/**
 * The ranges of lines that differ, in order, each one as large as it can
 * be: the patience diff, with the diff of Myers between anchors where a part
 * has no line that comes once on each side. Once `work` is spent, each part
 * that is left is one range; the parts stay in order and apart, so the
 * ranges are still a diff.
 */
function lineHunks(a: Int32Array, b: Int32Array, work: LineWork): Range[] {
  const hunks: Range[] = []
  // The parts go on the stack last first, so they come out in order.
  const todo: Range[] = [[0, a.length, 0, b.length]]
  while (todo.length) {
    let [fromA, toA, fromB, toB] = todo.pop()!
    while (fromA < toA && fromB < toB && a[fromA] === b[fromB]) {
      fromA++
      fromB++
    }
    while (fromA < toA && fromB < toB && a[toA - 1] === b[toB - 1]) {
      toA--
      toB--
    }
    if (fromA === toA && fromB === toB) continue
    const range: Range = [fromA, toA, fromB, toB]
    if (fromA < toA && fromB < toB && work.left > 0) {
      work.left -= toA - fromA + toB - fromB
      const found = anchors(a, b, range)
      if (found.length) {
        // The parts between the anchors that are not empty, from the last
        // one, with one push each: a spread of so many parts would pass the
        // size of the call stack.
        let [endA, endB] = [toA, toB]
        for (let at = found.length - 1; at >= 0; at--) {
          const [anchorA, anchorB] = found[at]!
          if (anchorA + 1 < endA || anchorB + 1 < endB)
            todo.push([anchorA + 1, endA, anchorB + 1, endB])
          ;[endA, endB] = [anchorA, anchorB]
        }
        if (fromA < endA || fromB < endB) todo.push([fromA, endA, fromB, endB])
        continue
      }
      const split = middle(a, b, range, work)
      // A split at an end of the range would split nothing.
      if (
        split &&
        (split[0] !== fromA || split[1] !== fromB) &&
        (split[0] !== toA || split[1] !== toB)
      ) {
        todo.push(
          [split[0], toA, split[1], toB],
          [fromA, split[0], fromB, split[1]],
        )
        continue
      }
    }
    const last = hunks.at(-1)
    if (last && last[1] === fromA && last[3] === fromB) {
      last[1] = toA
      last[3] = toB
    } else hunks.push(range)
  }
  return hunks
}

/**
 * The changes between `a` and `b` for the diff views (`DiffConfig.override`
 * of `@codemirror/merge`). A diff of lines, the patience diff with the diff
 * of Myers between its anchors, finds the ranges of lines that differ, and
 * the diff of characters of the package runs only inside each one. So a few
 * changes far apart in a large file make a few small chunks, which the views
 * draw one by one, where the package alone makes one chunk of the whole
 * range between them once that range is too long for it.
 *
 * A part with no anchor and over `MAX_LINE_EDITS` edits, a part that is left
 * after `MAX_LINE_WORK` steps, or a hunk with more than `MAX_HUNK` characters
 * on its shorter side, is one change of whole lines. The diff takes its
 * steps from `work`.
 */
export function groupedDiff(
  a: string,
  b: string,
  work: LineWork = { left: MAX_LINE_WORK },
): readonly Change[] {
  const ids = new Map<string, number>()
  const linesA = lines(a, ids)
  const linesB = lines(b, ids)
  const changes: Change[] = []
  for (const [fromLineA, toLineA, fromLineB, toLineB] of lineHunks(
    linesA.numbers,
    linesB.numbers,
    work,
  )) {
    const fromA = linesA.starts[fromLineA]!
    const toA = linesA.starts[toLineA]!
    const fromB = linesB.starts[fromLineB]!
    const toB = linesB.starts[toLineB]!
    if (
      fromA === toA ||
      fromB === toB ||
      Math.min(toA - fromA, toB - fromB) > MAX_HUNK
    ) {
      changes.push(new Change(fromA, toA, fromB, toB))
      continue
    }
    for (const change of diff(a.slice(fromA, toA), b.slice(fromB, toB), {
      scanLimit: SCAN_LIMIT,
    }))
      // The diff of the package can give a change with no text on either
      // side, which changes nothing.
      if (change.toA > change.fromA || change.toB > change.fromB)
        changes.push(
          new Change(
            change.fromA + fromA,
            change.toA + fromA,
            change.fromB + fromB,
            change.toB + fromB,
          ),
        )
  }
  return changes
}

/** The diff of the diff views, for `diffConfig` of `@codemirror/merge`. */
export const diffConfig = {
  override: (a: string, b: string) => groupedDiff(a, b),
}
