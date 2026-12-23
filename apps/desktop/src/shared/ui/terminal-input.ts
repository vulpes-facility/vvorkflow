/**
 * The input of a terminal for the keys that its page sends, such as the keys
 * of the toolbar of the Android terminal (docs/architecture/android.md,
 * "Terminals and recovery").
 */
export interface TerminalInput {
  /**
   * Sends the bytes of a key as the input of the user. The IME commits the
   * syllable that it composes first, as before a control key of the
   * keyboard, so the program gets the syllable before the key.
   */
  send(data: string): void
}

/**
 * The input of a terminal from its two steps: `commit` ends the open IME
 * composition and sends its text, and `input` sends the bytes of the key.
 */
export function terminalInput(
  commit: () => void,
  input: (data: string) => void,
): TerminalInput {
  return {
    send(data) {
      commit()
      input(data)
    },
  }
}
