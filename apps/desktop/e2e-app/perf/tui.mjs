// The load of an agent's TUI for the performance baseline
// (docs/conventions/performance.md): in the alternate screen, it draws the
// whole screen again at a fixed rate, with cursor moves, colors and Korean
// text, as Claude Code and Codex draw their screens. It echoes each key in
// the title, as flood.mjs does, and writes the number and the time of a
// frame in the title every third frame, so that the page sees the lag of
// the frames.
//
// Usage: node tui.mjs <seconds> <frames per second> <log file>
// Titles: "vvperf tui f=<frame>@<t>", with "k=<keys>@<t>" after a key,
// "vvperf tui done=<t>" after the last frame, and "vvperf tui exit" when it
// ends.
import { writeFileSync } from 'node:fs'
import { echo, now, quiet, title } from './keys.mjs'

const [seconds = '30', rate = '30', log] = process.argv.slice(2)
const interval = 1000 / Number(rate)
const words = [
  '한글',
  'output',
  '터미널',
  'agent',
  '입력',
  'diff',
  '확인',
  'tool',
]

/** The bytes of frame `n`: each row, a moving cursor, and a status line. */
function frame(n) {
  const columns = process.stdout.columns || 120
  const rows = process.stdout.rows || 30
  let text = '\x1b[H'
  for (let row = 1; row < rows; row++) {
    text += `\x1b[${row};1H\x1b[3${(row + n) % 8}m`
    let line = ''
    for (let word = 0; line.length < columns - 12; word++)
      line += `${words[(row + word + n) % words.length]} `
    text += `${line.slice(0, columns - 12)}\x1b[0m\x1b[K`
  }
  const spin = '|/-\\'[n % 4]
  text += `\x1b[${(n % (rows - 1)) + 1};${columns - 10}H\x1b[1;33m${spin} ${n}\x1b[0m`
  text += `\x1b[${rows};1H\x1b[7m 상태 frame ${n} \x1b[0m\x1b[K`
  return text
}

const start = now()
const state = { phase: `tui f=0@${start.toFixed(1)}` }
const keys = echo(state)
process.stdout.write('\x1b[?1049h\x1b[?25l')
let n = 0
const frames = []
for (let due = start; due - start < Number(seconds) * 1000; due += interval) {
  const wait = due - now()
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  const at = now()
  frames.push(at)
  process.stdout.write(frame(n))
  if (n % 3 === 0) {
    state.phase = `tui f=${n}@${at.toFixed(1)}`
    title(state)
  }
  n++
}
process.stdout.write('\x1b[?25h\x1b[?1049l')
// The page sends no key after this title, so that the keys go quiet.
state.phase = `tui done=${now().toFixed(1)}`
title(state)
await quiet(keys, 2000)
writeFileSync(
  log,
  JSON.stringify({
    frames: frames.length,
    start,
    end: now(),
    keys: keys.received,
  }),
)
state.phase = 'tui exit'
title(state)
process.exit(0)
