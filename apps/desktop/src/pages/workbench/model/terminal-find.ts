import { errorText, type Platform } from '@/shared/lib'
import { shortcutKey, type KeyPress } from './shortcuts'

/**
 * The event that opens the find bar of the terminal of a `[data-terminal]`
 * element, or gives the focus to its query when the bar is open.
 */
export const terminalFindEvent = 'vvorkflow:terminal-find'

/** What a key in the find bar of a terminal does. */
export type TerminalFindKey = 'previous' | 'next' | 'close' | 'find'

/**
 * The keys of the find bar of a terminal (docs/architecture/terminals.md,
 * "Find"). Enter goes to the previous match, up to older output, as in
 * Windows Terminal, whose search goes backward first, and in the terminal
 * of VS Code; Shift+Enter goes to the next match. F3 and Shift+F3 go to
 * the next and the previous match, as in VS Code. Command+G and
 * Command+Shift+G on macOS, as in Terminal.app, and Ctrl+Shift+G and
 * Ctrl+Shift+H on Linux, as in GNOME Terminal, do the same. The key that
 * opens the bar gives the focus to its query again, and Escape closes it.
 * Each other key goes on by the keyboard rule of the window.
 */
export function terminalFindKey(
  event: KeyPress,
  platform: Platform,
): TerminalFindKey | undefined {
  const { ctrlKey, shiftKey, metaKey, altKey } = event
  if (altKey) return
  const key = shortcutKey(event, platform)?.toLowerCase()
  if (!ctrlKey && !metaKey) {
    if (key === 'enter') return shiftKey ? 'next' : 'previous'
    if (key === 'f3') return shiftKey ? 'previous' : 'next'
    if (key === 'escape' && !shiftKey) return 'close'
    return
  }
  if (platform === 'macos') {
    if (!metaKey || ctrlKey) return
    if (key === 'g') return shiftKey ? 'previous' : 'next'
    if (key === 'f' && !shiftKey) return 'find'
    return
  }
  if (metaKey || !shiftKey) return
  if (key === 'f') return 'find'
  if (platform === 'linux' && key === 'g') return 'next'
  if (platform === 'linux' && key === 'h') return 'previous'
}

/**
 * The error of a query that is not a regular expression, with the flags of
 * the find of the terminal, or undefined.
 */
export function queryError(query: string, regex: boolean): string | undefined {
  if (!regex || !query) return
  try {
    new RegExp(query, 'g')
  } catch (error) {
    return errorText(error)
  }
}
