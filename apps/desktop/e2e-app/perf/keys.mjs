// The keys of a generator of the performance baseline
// (docs/conventions/performance.md): it reads the terminal in raw mode and
// writes each key that it gets in the title of the terminal, with its count
// and its time, so that the page sees when the echo of each key arrives. The
// log of the keys has, for each read, the time of the read, its text, the
// time when the console took the title of the echo, and the milliseconds
// that the generator spent in its own writes since the read before.

/** Milliseconds since the epoch, with a fraction. */
export const now = () => performance.timeOrigin + performance.now()

/**
 * Writes the title of `state`: its phase and the last key that it got. Calls
 * `written` with the time when the console took it.
 */
export function title(state, written) {
  const key = state.count ? ` k=${state.count}@${state.at.toFixed(1)}` : ''
  process.stdout.write(`\x1b]0;vvperf ${state.phase}${key}\x07`, () =>
    written?.(now()),
  )
}

/**
 * Reads the keys of the terminal into `state` and echoes each in the title.
 * Each character counts once: one Korean syllable is one key.
 */
export function echo(state) {
  const keys = { received: [], last: now() }
  state.count = 0
  state.blocked = 0
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (text) => {
    const at = now()
    keys.last = at
    const entry = [at, text, null, state.blocked]
    state.blocked = 0
    keys.received.push(entry)
    state.count += [...text].length
    state.at = at
    title(state, (written) => {
      entry[2] = written
    })
  })
  return keys
}

/** Waits until no key came for `ms` milliseconds. */
export async function quiet(keys, ms) {
  keys.last = Math.max(keys.last, now())
  while (now() - keys.last < ms)
    await new Promise((resolve) => setTimeout(resolve, 100))
}
