/** Who takes a key that the user presses in a terminal. */
export type TerminalKeyTarget = 'terminal' | 'workbench' | 'copy'

/** The parts of a keyboard event that decide its target. */
interface KeyPress {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/**
 * Decides who takes a key that the user presses in a terminal. The program
 * gets each key that the terminal emulators of the system give to a program,
 * also Tab, Escape, and the function keys. On macOS the Command keys go to
 * the workbench, because a terminal program never gets them, as in iTerm2
 * and Terminal.app. A TUI needs the Ctrl keys, such as Ctrl+W, so on Windows
 * and Linux only the Ctrl+Shift letters go to the workbench, as in Windows
 * Terminal and GNOME Terminal, and Ctrl+Shift+C copies the selection. The
 * keyboard leaves the terminal with the shortcut of the Explorer, which is
 * one of those keys (WCAG 2.2 SC 2.1.2).
 */
export function terminalKeyTarget(
  event: KeyPress,
  mac: boolean,
): TerminalKeyTarget {
  if (mac) return event.metaKey ? 'workbench' : 'terminal'
  // Only the letters: a program needs Ctrl+Shift with a symbol, such as
  // Ctrl+Shift+- for undo in readline.
  const letter = /^[a-z]$/i.test(event.key)
  if (event.ctrlKey && event.shiftKey && !event.altKey && letter)
    return event.key.toLowerCase() === 'c' ? 'copy' : 'workbench'
  return 'terminal'
}
