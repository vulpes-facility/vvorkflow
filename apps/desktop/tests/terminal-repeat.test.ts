import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { Terminal as BrowserTerminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { limitRepeat, repeatHandler } from '../src/shared/ui/terminal-repeat.ts'

// The limit of REP in the terminal of the web UI, which is the limit of the
// engine (docs/architecture/terminals.md, "Screen state"). The screen test
// (`terminal-screens.test.ts`) compares the screens of both with the record
// `repeat`.

/** The installed xterm.js packages: the web UI and the screen test use them. */
const packages = {
  '@xterm/xterm': BrowserTerminal,
  '@xterm/headless': HeadlessTerminal,
}

type Package = (typeof packages)[keyof typeof packages]
type Terminal = InstanceType<Package>

function newTerminal(Package: Package): Terminal {
  const terminal = new Package({
    cols: 80,
    rows: 24,
    scrollback: 5000,
    allowProposedApi: true,
  })
  terminal.loadAddon(new Unicode11Addon())
  terminal.unicode.activeVersion = '11'
  return terminal
}

/**
 * The lines of the buffer after the output, without the empty end of each
 * line, with `limit` applied to the terminal before the output.
 */
async function lines(
  Package: Package,
  output: string,
  limit: (terminal: Terminal) => void = () => {},
): Promise<string[]> {
  const terminal = newTerminal(Package)
  limit(terminal)
  await new Promise<void>((resolve) => terminal.write(output, resolve))
  const buffer = terminal.buffer.active
  const text: string[] = []
  for (let y = 0; y < buffer.length; y++)
    text.push(buffer.getLine(y)?.translateToString(true) ?? '')
  text.push(`cursor ${buffer.cursorX},${buffer.cursorY}`)
  terminal.dispose()
  return text.filter((line) => line !== '')
}

describe.each(Object.entries(packages))(
  'the limit of REP in %s',
  (_, Package) => {
    it('finds the function of xterm.js that prints a REP', () => {
      // A later version of xterm.js can remove this private member. Then the
      // limit prints nothing for a large count, so this test stops the
      // upgrade until the limit uses the new version.
      const terminal = newTerminal(Package)
      expect(
        repeatHandler(terminal),
        'xterm.js has _core._inputHandler.repeatPrecedingCharacter',
      ).toBeTypeOf('function')
      terminal.dispose()
    })

    it('prints one line of characters for a larger count, also for the largest one', async () => {
      expect(await lines(Package, '가\x1b[81b', limitRepeat)).toEqual([
        '가'.repeat(40),
        '가'.repeat(40),
        '가',
        'cursor 2,2',
      ])
      // Without the limit, xterm.js prints 2,147,483,647 characters here, and
      // takes about a minute.
      expect(await lines(Package, 'a\x1b[2147483647b', limitRepeat)).toEqual([
        'a'.repeat(80),
        'a',
        'cursor 1,1',
      ])
    })

    it('changes nothing for a count of one line or less', async () => {
      for (const output of [
        'a\x1b[b',
        'a\x1b[79b',
        'a\x1b[80b',
        'e\u0301\x1b[80b',
      ])
        expect(await lines(Package, output, limitRepeat), output).toEqual(
          await lines(Package, output),
        )
    })
  },
)

describe('the limit of REP without the function of xterm.js', () => {
  // A terminal without the private part of xterm.js, as a later version can
  // be.
  const withoutCore = (terminal: Terminal) =>
    limitRepeat({ cols: terminal.cols, parser: terminal.parser })

  it('prints nothing for a larger count', async () => {
    for (const output of ['a\x1b[81b', 'a\x1b[100000b'])
      expect(
        await lines(HeadlessTerminal, output, withoutCore),
        output,
      ).toEqual(['a', 'cursor 1,0'])
  })

  it('changes nothing for a count of one line or less', async () => {
    for (const output of ['a\x1b[b', 'a\x1b[80b'])
      expect(
        await lines(HeadlessTerminal, output, withoutCore),
        output,
      ).toEqual(await lines(HeadlessTerminal, output))
  })
})
