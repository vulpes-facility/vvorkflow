// The keys of a generator of the performance baseline
// (docs/conventions/performance.md): it reads the terminal in raw mode and
// writes each key that it gets in the title of the terminal, with its count
// and its time, so that the page sees when the echo of each key arrives.

/** Milliseconds since the epoch, with a fraction. */
export const now = () => performance.timeOrigin + performance.now()

/** Writes the title of `state`: its phase and the last key that it got. */
export function title(state) {
  const key = state.count ? ` k=${state.count}@${state.at.toFixed(1)}` : ''
  process.stdout.write(`\x1b]0;vvperf ${state.phase}${key}\x07`)
}

/**
 * Reads the keys of the terminal into `state` and echoes each in the title.
 * Each character counts once: one Korean syllable is one key.
 */
export function echo(state) {
  const keys = { received: [], last: now() }
  state.count = 0
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (text) => {
    const at = now()
    keys.last = at
    keys.received.push([at, text])
    state.count += [...text].length
    state.at = at
    title(state)
  })
  return keys
}

/** Waits until no key came for `ms` milliseconds. */
export async function quiet(keys, ms) {
  keys.last = Math.max(keys.last, now())
  while (now() - keys.last < ms)
    await new Promise((resolve) => setTimeout(resolve, 100))
}
