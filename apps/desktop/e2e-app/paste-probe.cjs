// A program that reads the terminal as Claude Code does, for
// system-input.test.ts: raw input with bracketed paste, and with the Kitty
// keys when the third argument is `kitty`. It prints `<name>-ready`, keeps
// each byte of the input until a plain `q`, and writes them to the file of
// the second argument as a JSON string. Node.js and Bun both run it.
const { writeFileSync } = require('node:fs')
const [name, log, kitty] = process.argv.slice(2)
const flags = kitty === 'kitty'
process.stdin.setRawMode(true)
process.stdout.write(`\x1b[?2004h${flags ? '\x1b[>1u' : ''}${name}-ready\r\n`)
let input = ''
process.stdin.on('data', (data) => {
  input += data.toString('utf8')
  if (!input.endsWith('q')) return
  writeFileSync(log, JSON.stringify(input))
  process.stdout.write(`${flags ? '\x1b[<u' : ''}\x1b[?2004l`)
  process.exit(0)
})
