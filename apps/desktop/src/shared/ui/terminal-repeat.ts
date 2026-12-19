/**
 * The most characters that one REP (`CSI Ps b`) prints, in lines of the
 * terminal: a REP with a larger count prints this many. The engine has the
 * same limit (`REPEAT_LINES` in
 * `crates/vvorkflow-engine/src/terminal/emulator.rs`), so that the terminal
 * shows the screen that the engine keeps (docs/architecture/terminals.md,
 * "Screen state").
 */
export const REPEAT_LINES = 1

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

/** The handler of REP of xterm.js, which the public API does not show. */
interface Core {
  _core?: {
    _inputHandler?: {
      repeatPrecedingCharacter?: (params: { params: Int32Array }) => boolean
    }
  }
}

/**
 * Limits each REP of the program to {@link REPEAT_LINES} lines of characters.
 * xterm.js copies all the characters of a REP into one array before it prints
 * them: a count of 2,147,483,647 blocks the window for about a minute.
 *
 * @returns The handler, which `dispose` removes.
 */
export function limitRepeat(terminal: RepeatTerminal): { dispose(): void } {
  const input = (terminal as Core)._core?._inputHandler
  return terminal.parser.registerCsiHandler({ final: 'b' }, (params) => {
    const limit = REPEAT_LINES * terminal.cols
    const count = typeof params[0] === 'number' ? params[0] : 0
    if (count <= limit || !input?.repeatPrecedingCharacter) return false
    input.repeatPrecedingCharacter({ params: Int32Array.of(limit) })
    return true
  })
}
