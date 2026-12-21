import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { limitRepeat } from '../src/shared/ui/terminal-repeat.ts'

// The screen bytes of the engine, for the records of
// `crates/vvorkflow-engine/tests/screens/`: a terminal that gets the screen
// bytes of a position MUST show the same as a terminal that gets the output up
// to that position, and the same again after the output that follows
// (docs/architecture.md, "Screen state").

const folder = fileURLToPath(
  new URL('../../../crates/vvorkflow-engine/tests/screens/', import.meta.url),
)

interface Frame {
  position: number
  columns: number
  rows: number
  screen: Uint8Array
}

function readFrames(name: string): Frame[] {
  const data = readFileSync(`${folder}${name}.screens`)
  const frames: Frame[] = []
  let at = 0
  while (at < data.length) {
    const end = data.indexOf(0x0a, at)
    const [position, columns, rows, length] = data
      .subarray(at, end)
      .toString('latin1')
      .split(' ')
      .map(Number)
    const screen = data.subarray(end + 1, end + 1 + length)
    frames.push({ position, columns, rows, screen })
    at = end + 1 + length + 1
  }
  return frames
}

const records = readFileSync(`${folder}records.txt`, 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => {
    const [name, columns, rows, ...changes] = line.trim().split(/\s+/)
    // Each change of the size: `@<position>:<columns>x<rows>`.
    const resizes = changes.map((change) => {
      const [position, size] = change.slice(1).split(':')
      const [cols, lines] = size.split('x').map(Number)
      return { position: Number(position), cols, lines }
    })
    return { name, columns: Number(columns), rows: Number(rows), resizes }
  })

type Resize = (typeof records)[number]['resizes'][number]

/**
 * Writes a record to a terminal from `start`, and changes the size after
 * each position where the record does.
 */
class Player {
  readonly terminal: Terminal
  private readonly output: Uint8Array
  private readonly resizes: Resize[]
  private at: number
  private next: number

  constructor(
    terminal: Terminal,
    output: Uint8Array,
    resizes: Resize[],
    start = 0,
  ) {
    this.terminal = terminal
    this.output = output
    this.resizes = resizes
    this.at = start
    // The screen of a position comes after the changes at that position.
    this.next = resizes.filter(
      (resize) => resize.position <= start && start > 0,
    ).length
  }

  async playTo(position: number): Promise<void> {
    while (
      this.next < this.resizes.length &&
      this.resizes[this.next].position <= position
    ) {
      const { position: change, cols, lines } = this.resizes[this.next++]
      await write(this.terminal, this.output.subarray(this.at, change))
      this.at = change
      this.terminal.resize(cols, lines)
    }
    await write(this.terminal, this.output.subarray(this.at, position))
    this.at = position
  }
}

/**
 * A terminal with the options of the terminal view of the web UI, and with
 * the keyboard modes of a session on Windows: the win32 input mode and the
 * Kitty keyboard protocol. A terminal without them ignores their sequences.
 */
function newTerminal(cols: number, rows: number): Terminal {
  const terminal = new Terminal({
    cols,
    rows,
    scrollback: 5000,
    cursorBlink: false,
    allowProposedApi: true,
    vtExtensions: { win32InputMode: true, kittyKeyboard: true },
  })
  terminal.loadAddon(new Unicode11Addon())
  terminal.unicode.activeVersion = '11'
  limitRepeat(terminal)
  return terminal
}

function write(terminal: Terminal, data: Uint8Array): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

/** The parts of the core of xterm.js that the public API does not show. */
interface Core {
  buffer: {
    scrollTop: number
    scrollBottom: number
    savedX: number
    savedY: number
  }
  buffers: { normal: Core['buffer']; alt: Core['buffer'] }
  coreService: {
    isCursorHidden: boolean
    decPrivateModes: {
      cursorStyle?: string
      cursorBlink?: boolean
      colorSchemeUpdates: boolean
      win32InputMode: boolean
    }
    kittyKeyboard: {
      flags: number
      mainFlags: number
      altFlags: number
      mainStack: number[]
      altStack: number[]
    }
  }
  mouseStateService: { activeEncoding: string }
  _inputHandler: {
    _curAttrData: {
      fg: number
      bg: number
      extended: { ext: number; urlId: number }
    }
  }
}

function core(terminal: Terminal): Core {
  return (terminal as unknown as { _core: Core })._core
}

/** The state of a terminal that the comparison reads. */
function state(terminal: Terminal): unknown {
  const buffers = {
    normal: terminal.buffer.normal,
    alternate: terminal.buffer.alternate,
  }
  const cell = terminal.buffer.active.getNullCell()
  const lines = Object.fromEntries(
    Object.entries(buffers).map(([name, buffer]) => {
      const rows: unknown[] = []
      for (let y = 0; y < buffer.length; y++) {
        const line = buffer.getLine(y)
        if (!line) continue
        const cells: unknown[] = []
        for (let x = 0; x < terminal.cols; x++) {
          if (!line.getCell(x, cell)) continue
          const background = [cell.getBgColorMode(), cell.getBgColor()]
          // An empty cell keeps only its background color.
          cells.push(
            cell.getChars() === ''
              ? [cell.getWidth(), background]
              : [
                  cell.getChars(),
                  cell.getWidth(),
                  cell.getFgColorMode(),
                  cell.getFgColor(),
                  ...background,
                  cell.isBold(),
                  cell.isDim(),
                  cell.isItalic(),
                  cell.isUnderline(),
                  cell.isBlink(),
                  cell.isInverse(),
                  cell.isInvisible(),
                  cell.isStrikethrough(),
                  cell.isOverline(),
                ],
          )
        }
        // One string for each line: the deep comparison of each cell took
        // most of the time of the test, and a string still shows the line
        // that differs.
        rows.push(JSON.stringify({ wrapped: line.isWrapped, cells }))
      }
      return [name, { length: buffer.length, baseY: buffer.baseY, rows }]
    }),
  )
  const internals = core(terminal)
  const regions = Object.fromEntries(
    Object.entries(internals.buffers).map(([name, buffer]) => [
      name,
      [buffer.scrollTop, buffer.scrollBottom, buffer.savedX, buffer.savedY],
    ]),
  )
  const attributes = internals._inputHandler._curAttrData
  return {
    type: terminal.buffer.active.type,
    cursor: [terminal.buffer.active.cursorX, terminal.buffer.active.cursorY],
    lines,
    regions,
    modes: terminal.modes,
    // The program hears of a change of the color scheme (DECSET 2031).
    colorSchemeUpdates:
      internals.coreService.decPrivateModes.colorSchemeUpdates,
    // The keyboard modes: the win32 input mode (DECSET 9001), and the Kitty
    // keyboard flags of the program, with the stack of each screen.
    win32InputMode: internals.coreService.decPrivateModes.win32InputMode,
    kitty: structuredClone(internals.coreService.kittyKeyboard),
    hidden: internals.coreService.isCursorHidden,
    shape: internals.coreService.decPrivateModes.cursorStyle,
    shapeBlink: internals.coreService.decPrivateModes.cursorBlink,
    encoding: internals.mouseStateService.activeEncoding,
    blink: terminal.options.cursorBlink,
    convertEol: terminal.options.convertEol,
    attributes: [attributes.fg, attributes.bg, attributes.extended.ext],
  }
}

describe('the screen bytes of the engine', () => {
  for (const { name, columns, rows, resizes } of records) {
    it(`draw the state of the record ${name}`, async () => {
      const output = readFileSync(`${folder}${name}.out`)
      const frames = readFrames(name)
      expect(frames.length).toBeGreaterThan(0)
      const all = new Player(newTerminal(columns, rows), output, resizes)
      await all.playTo(output.length)
      const end = state(all.terminal)
      const upTo = new Player(newTerminal(columns, rows), output, resizes)
      for (const { position, columns: cols, rows: lines, screen } of frames) {
        await upTo.playTo(position)
        // The engine does not keep an open link (OSC 8): the text after the
        // position is not in the link.
        if (core(upTo.terminal)._inputHandler._curAttrData.extended.urlId)
          continue
        const drawn = new Player(
          newTerminal(cols, lines),
          output,
          resizes,
          position,
        )
        await write(drawn.terminal, screen)
        expect(state(drawn.terminal), `at ${position}`).toEqual(
          state(upTo.terminal),
        )
        await drawn.playTo(output.length)
        expect(state(drawn.terminal), `from ${position}`).toEqual(end)
        drawn.terminal.dispose()
      }
    })
  }
})
