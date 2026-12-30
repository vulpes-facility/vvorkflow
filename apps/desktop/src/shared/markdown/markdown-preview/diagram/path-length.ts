/** How many numbers each command of a path takes. */
const taken: Record<string, number> = {
  m: 2,
  l: 2,
  t: 2,
  h: 1,
  v: 1,
  q: 4,
  s: 4,
  c: 6,
  a: 7,
  z: 0,
}

const commands = /([a-df-z])([^a-df-z]*)/gi

/** The numbers in a value of SVG. */
export const numbersOf = (text = ''): number[] =>
  (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number)

/**
 * A length that is never smaller than the length of an SVG path, from its
 * points and control points in their order; NaN for a path that is not right.
 */
export function pathLength(path: string): number {
  let length = 0
  let at = { x: 0, y: 0 }
  let start = at
  const go = (to: typeof at) => {
    length += Math.abs(to.x - at.x) + Math.abs(to.y - at.y)
    at = to
  }
  for (const [, letter = '', rest] of path.matchAll(commands)) {
    const command = letter.toLowerCase()
    const values = numbersOf(rest)
    const count = taken[command]
    if (count === undefined || values.length % (count || Infinity) !== 0)
      return NaN
    if (command === 'z') go(start)
    for (let first = 0; first < values.length; first += count) {
      const from = letter === command ? at : { x: 0, y: 0 }
      const [a = 0, b = 0, ...more] = values.slice(first, first + count)
      if (command === 'h') go({ x: from.x + a, y: at.y })
      else if (command === 'v') go({ x: at.x, y: from.y + a })
      else if (command === 'm' && first === 0)
        start = at = { x: from.x + a, y: from.y + b }
      else {
        // An arc is never longer than its ellipse.
        if (command === 'a') length += 7 * Math.max(Math.abs(a), Math.abs(b))
        const points = command === 'a' ? more.slice(3) : [a, b, ...more]
        for (let point = 0; point < points.length; point += 2)
          go({
            x: from.x + (points[point] ?? NaN),
            y: from.y + (points[point + 1] ?? NaN),
          })
      }
    }
  }
  return length
}
