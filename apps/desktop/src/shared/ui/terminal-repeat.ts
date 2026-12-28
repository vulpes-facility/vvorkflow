import { repeatHandler } from './xterm-internals'

/**
 * The most characters that one REP (`CSI Ps b`) prints, in lines of the
 * terminal: a REP with a larger count prints this many. The engine has the
 * same limit (`REPEAT_LINES` in
 * `crates/vvorkflow-engine/src/terminal/emulator.rs`), so that the terminal
 * shows the screen that the engine keeps (docs/architecture/terminals.md,
 * "Screen state").
 */
const REPEAT_LINES = 1

/** The part of xterm.js that a limit of REP needs: the browser or headless terminal. */
interface RepeatTerminal {
  readonly cols: number
  readonly parser: {
    registerCsiHandler(
      id: { final: string },
      callback: (params: (number | number[])[]) => boolean,
    ): { dispose(): void }
  }
}

/**
 * Limits each REP of the program to {@link REPEAT_LINES} lines of characters.
 * xterm.js copies all the characters of a REP into one array before it prints
 * them: a count of 2,147,483,647 blocks the window for about a minute.
 * Without `repeatHandler` of `xterm-internals.ts`, which prints a REP with
 * another count, a REP with a larger count prints nothing.
 *
 * @returns The handler, which `dispose` removes.
 */
export function limitRepeat(terminal: RepeatTerminal): { dispose(): void } {
  const repeat = repeatHandler(terminal)
  return terminal.parser.registerCsiHandler({ final: 'b' }, (params) => {
    const limit = REPEAT_LINES * terminal.cols
    const count = typeof params[0] === 'number' ? params[0] : 0
    if (count <= limit) return false
    repeat?.(limit)
    return true
  })
}
