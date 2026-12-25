// A program that reads the terminal as Claude Code does, for
// system-input.test.ts: raw input with bracketed paste, with the Kitty keys
// when the third argument is `kitty`, and also with the win32 input mode
// turned off (`CSI ? 9001 l`), as Claude Code writes it, when it is
// `claude`. It prints `<name>-ready`, keeps each byte of the input until a
// plain `q`, and writes them to the file of the second argument as a JSON
// string. Node.js and Bun both run it.
const { writeFileSync } = require('node:fs')
const [name, log, keys] = process.argv.slice(2)
const flags = keys === 'kitty' || keys === 'claude'
const modes = `\x1b[?2004h${flags ? '\x1b[>1u' : ''}${keys === 'claude' ? '\x1b[?9001l' : ''}`
process.stdin.setRawMode(true)
process.stdout.write(`${modes}${name}-ready\r\n`)
let input = ''
process.stdin.on('data', (data) => {
  input += data.toString('utf8')
  if (!input.endsWith('q')) return
  writeFileSync(log, JSON.stringify(input))
  process.stdout.write(`${flags ? '\x1b[<u' : ''}\x1b[?2004l`)
  process.exit(0)
})
