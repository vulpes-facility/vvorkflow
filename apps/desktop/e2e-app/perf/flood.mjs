// The output of a terminal for the performance baseline
// (docs/conventions/performance.md): a fixed amount of lines, plain or with
// colors and Korean wide characters. It reads the keys of the terminal in
// raw mode, as an agent's TUI does, and echoes each one in the title of the
// terminal with the time it got it, so that the baseline measures the echo
// of a key while the output runs.
//
// Usage: node flood.mjs <ascii|ansi> <megabytes> [block|yield] <log file>
// A blocking generator writes the next block as soon as the console takes
// the last one, as a simple program does. A yielding one waits for one turn
// of its event loop after each block, so it reads the keys between blocks,
// as a TUI does. Each read notes the time that the generator spent in its
// own writes since the read before.
// Titles: "vvperf flood start=<t>", then "... k=<keys>@<t>" for each key,
// "... done=<t>" after the last byte, and "... exit" when it ends. Each <t>
// is milliseconds since the epoch.
import { writeFileSync } from 'node:fs'
import { echo, now, quiet, title } from './keys.mjs'

const [variant = 'ascii', megabytes = '50', ...rest] = process.argv.slice(2)
const log = rest.at(-1)
const mode = rest.length > 1 ? rest[0] : 'block'
const total = Number(megabytes) * 1024 * 1024

/** 64 KiB of lines of 100 columns. */
function block() {
  const lines = []
  let size = 0
  for (let n = 0; size < 65536; n++) {
    const line =
      variant === 'ansi'
        ? `\x1b[3${n % 8}m${String(n).padStart(6, '0')} \x1b[1m한글 출력\x1b[22m ` +
          `\x1b[4${(n + 3) % 8}m${'가나다라마바사'.repeat(4)}\x1b[49m ` +
          `\x1b[9${n % 8}m${'output'.repeat(4)}\x1b[0m\r\n`
        : `${String(n).padStart(6, '0')} ${'abcdefghijklmnopqrstuvwxyz'.repeat(3)}${'0123456789'.repeat(1)}0123456\r\n`
    lines.push(line)
    size += Buffer.byteLength(line)
  }
  return Buffer.from(lines.join(''))
}

const chunk = block()
const start = now()
const state = { phase: `flood start=${start.toFixed(1)}` }
const keys = echo(state)
title(state)
let written = 0
while (written < total) {
  const before = now()
  const flushed = process.stdout.write(chunk)
  state.blocked += now() - before
  if (!flushed)
    await new Promise((resolve) => process.stdout.once('drain', resolve))
  else if (mode === 'yield')
    await new Promise((resolve) => setImmediate(resolve))
  written += chunk.length
}
const done = now()
state.phase = `flood start=${start.toFixed(1)} done=${done.toFixed(1)}`
title(state)
await quiet(keys, 2000)
writeFileSync(
  log,
  JSON.stringify({
    variant,
    mode,
    bytes: written,
    start,
    done,
    keys: keys.received,
  }),
)
state.phase = 'flood exit'
title(state)
process.exit(0)
