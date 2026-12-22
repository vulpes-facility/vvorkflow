// The keys of S4b and S4c against the characters that the generator read
// (docs/conventions/performance.md, S4b). A key that is lost, repeated or
// read as Latin letters shifts each character after it, so the keys and the
// characters are matched by their text, and a key has an echo only when the
// generator read it.

/** A key that the baseline sent, and when. */
export interface Sent {
  at: number
  text: string
  /** The Latin letters of a Korean syllable, which an IME can leave. */
  latin?: string
}

/** The count of each result of the keys of a run. */
export interface InputErrors {
  ok: number
  lost: number
  repeated: number
  latin: number
  other: number
}

/** The keys of a run, matched with the characters that the generator read. */
export interface Matched {
  errors: InputErrors
  /**
   * For each key, the index of its last character in the characters read,
   * or -1 for a key with no character of its own: lost, or read as Latin.
   */
  read: number[]
}

type Step = keyof InputErrors

/**
 * Matches the keys with the characters `received`, with the fewest errors:
 * a key that the generator read is `ok`, a key that it did not read is
 * `lost`, the same character again just after its key is `repeated`, the
 * Latin letters of a syllable are `latin`, and each other character is
 * `other`. Each error costs one, so an extra character never takes the place
 * of a key that comes after it.
 */
export function matchKeys(sent: Sent[], received: string): Matched {
  const chars = [...received]
  const width = chars.length + 1
  const at = (key: number, char: number) => key * width + char
  // The fewest errors from each key and character to the end, and the step
  // that gives them.
  const cost = new Float64Array((sent.length + 1) * width).fill(Infinity)
  const steps: Step[] = []
  const moves = (key: number, char: number) => {
    const found: [Step, number, number][] = []
    const text = sent[key]
    if (text) {
      const own = [...text.text]
      if (chars.slice(char, char + own.length).join('') === text.text)
        found.push(['ok', key + 1, char + own.length])
      const latin = text.latin ? [...text.latin] : []
      if (
        latin.length &&
        chars.slice(char, char + latin.length).join('') === text.latin
      )
        found.push(['latin', key + 1, char + latin.length])
    }
    if (char < chars.length && key > 0 && chars[char] === sent[key - 1].text)
      found.push(['repeated', key, char + 1])
    if (text) found.push(['lost', key + 1, char])
    if (char < chars.length) found.push(['other', key, char + 1])
    return found
  }
  for (let key = sent.length; key >= 0; key--)
    for (let char = chars.length; char >= 0; char--) {
      if (key === sent.length && char === chars.length) {
        cost[at(key, char)] = 0
        continue
      }
      // The steps in their order of preference, for an equal count.
      for (const [step, nextKey, nextChar] of moves(key, char)) {
        const total = (step === 'ok' ? 0 : 1) + cost[at(nextKey, nextChar)]
        if (total < cost[at(key, char)]) {
          cost[at(key, char)] = total
          steps[at(key, char)] = step
        }
      }
    }
  const errors: InputErrors = {
    ok: 0,
    lost: 0,
    repeated: 0,
    latin: 0,
    other: 0,
  }
  const read = sent.map(() => -1)
  let [key, char] = [0, 0]
  while (key < sent.length || char < chars.length) {
    const step = steps[at(key, char)]
    errors[step]++
    const [, nextKey, nextChar] = moves(key, char).find(([s]) => s === step)!
    if (step === 'ok') read[key] = nextChar - 1
    ;[key, char] = [nextKey, nextChar]
  }
  return { errors, read }
}

/** Whether the generator read each key once, as it was sent. */
export const exact = ({ errors }: Matched) =>
  errors.lost + errors.repeated + errors.latin + errors.other === 0

/**
 * The time that the echo of each key arrived in the page, after the key:
 * the first title with a count of characters that holds its character, or
 * NaN for a key that the generator did not read.
 */
export function echoes(
  sent: Sent[],
  matched: Matched,
  log: [number, string][],
) {
  const arrived: number[] = []
  for (const [at, title] of log) {
    const count = Number(/k=(\d+)@/.exec(title)?.[1] ?? 0)
    while (arrived.length < count) arrived.push(at)
  }
  return sent.map((key, index) => {
    const char = matched.read[index]
    return char < 0 ? NaN : (arrived[char] ?? NaN) - key.at
  })
}
