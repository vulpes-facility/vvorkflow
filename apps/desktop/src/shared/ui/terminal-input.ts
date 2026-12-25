import type { Terminal } from '@xterm/xterm'

/** A tap or Resume input asks for typing, also after a keyboard dismissal. */
export function focusForTyping(terminal: Terminal) {
  const input = terminal.textarea
  if (input?.inputMode === 'none') input.removeAttribute('inputmode')
  terminal.focus()
}

/**
 * The input of a terminal for the keys that its page sends, such as the keys
 * of the toolbar of the Android terminal (docs/architecture/android.md,
 * "Terminals and recovery").
 */
export interface TerminalInput {
  /**
   * Sends the bytes of a key as the input of the user. The IME ends the
   * syllable that it composes first, so the program gets the syllable once,
   * before the key, and the next key of the IME starts a new syllable.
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

/**
 * Moves the focus out of the input of a terminal and back, with `commit` in
 * between, so that the browser and the IME end the composition, as for a
 * press on another control. `moving` is true while the focus moves, also
 * when a listener throws, so the focus reports of the program do not stay
 * muted. The viewport of a phone does not scroll to the input.
 */
export function refocus(
  input: Pick<HTMLElement, 'blur' | 'focus'>,
  commit: () => void,
  moving: (on: boolean) => void,
) {
  moving(true)
  try {
    input.blur()
    commit()
    input.focus({ preventScroll: true })
  } finally {
    moving(false)
  }
}
