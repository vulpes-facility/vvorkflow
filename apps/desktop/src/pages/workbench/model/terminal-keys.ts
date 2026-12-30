import { imeKey, isWindowsPath, type Platform } from '@/shared/lib'
import {
  chord,
  keysOf,
  normalize,
  shortcutKey,
  type KeyPress,
} from './shortcuts'

/**
 * Whether a key is a key of a zoom command of the table, which the standard
 * terminal of each system keeps for its zoom (docs/architecture/terminals.md,
 * "Zoom").
 */
function zoomKey(event: KeyPress, platform: Platform) {
  const key = chord(event, platform)
  return (
    !!key &&
    ['zoom-in', 'zoom-out', 'zoom-reset'].some((id) =>
      keysOf(id, platform).some((other) => normalize(other, platform) === key),
    )
  )
}

/**
 * Whether the terminal of a session in the desktop app takes the keyboard
 * modes of Windows Terminal (docs/architecture/terminals.md, "Keys on
 * Windows"). A session of an engine on Windows runs in ConPTY, and the
 * engine gives its folder as its own absolute path: a path of Windows.
 */
export function windowsKeyboard(folder: string | undefined): boolean {
  return isWindowsPath(folder ?? '')
}

/** The native menu must leave the same keys to xterm as the window.
 * A user can also bind a different command to the selection paste key. */
export function macTerminalShortcut(shortcut?: string) {
  if (!shortcut) return 'workbench'
  if (shortcut.startsWith('ctrl+')) return 'terminal'
  const key = normalize(shortcut, 'macos')
  if (key === 'mod+shift+v') return 'selection'
  if (key === 'mod+v') return 'paste'
  if (key === 'mod+c') return 'copy'
  return 'workbench'
}

/**
 * The window sees keydown before xterm. Only a matching workbench command
 * can consume a workbench candidate. The rest reach the terminal.
 */
export function terminalKeyTarget(event: KeyPress, platform: Platform) {
  if (imeKey(event)) return 'ime'
  const { ctrlKey, shiftKey, metaKey, altKey } = event
  if (platform === 'macos' && metaKey)
    return macTerminalShortcut(chord(event, platform))
  // The text of AltGr has no key here, so it reaches the program as text.
  const key = shortcutKey(event, platform)?.toLowerCase() ?? ''
  // The terminals of the systems keep these keys for their tabs: Windows
  // Terminal Ctrl+Tab, GNOME Terminal Ctrl+PageUp and Ctrl+PageDown, and
  // Terminal.app Ctrl+Tab.
  if (ctrlKey && !metaKey && !altKey && /^(tab|pageup|pagedown)$/.test(key))
    return 'workbench'
  if (platform === 'macos' || metaKey || altKey) return 'terminal'
  if (zoomKey(event, platform)) return 'workbench'
  if (platform === 'linux') {
    // WebKitGTK can delay window blur until its native paste completes.
    // Use the cancellable GTK read that Ctrl+Shift+Insert and Paste use.
    if (ctrlKey && shiftKey && key === 'v') return 'clipboard'
    if (key === 'insert') {
      if (shiftKey) return ctrlKey ? 'clipboard' : 'selection'
      if (ctrlKey) return 'copy'
    }
  }
  if (platform === 'windows') {
    if (ctrlKey && key === 'v') return 'paste'
    if (ctrlKey && key === 'c') return 'copy'
    if (ctrlKey && shiftKey && key === 'a') return 'selectAll'
    if (key === 'insert' && ctrlKey !== shiftKey)
      return ctrlKey ? 'copy' : 'paste'
    if (!ctrlKey && !shiftKey) {
      if (key === 'enter') return 'copy'
      if (key === 'escape') return 'clear'
    }
  }
  // Ctrl+Shift+F opens the find of the terminal, as in Windows Terminal and
  // GNOME Terminal, and Ctrl+F stays with the program
  // (docs/architecture/terminals.md, "Find").
  if (ctrlKey && shiftKey && key === 'f') return 'find'
  // Ctrl+Shift with a digit is no key of a program in a standard terminal;
  // Windows Terminal keeps it for its tabs too. The layout does not change
  // the digit, which the position gives.
  if (ctrlKey && shiftKey && /^[a-z1-9]$/.test(key))
    return key === 'c' ? 'copy' : 'workbench'
  // Ctrl+Shift with the key of the backquote is New terminal, as in VS Code:
  // it prints ~ on a US layout, and the rule gives the ` of the position for
  // a character of another layout there, which runs no command and goes on
  // to the program.
  if (ctrlKey && shiftKey && (key === '~' || key === '`')) return 'workbench'
  return 'terminal'
}

/**
 * The control characters of the digits 2 to 8 of a VT220 keyboard: NUL, ESC,
 * FS, GS, RS, US and DEL.
 */
const digitControls = '\x00\x1b\x1c\x1d\x1e\x1f\x7f'

/**
 * The control character that Ctrl makes of a character, by the rule of the
 * VT220 keyboard that `_makeCtrlChar` of Windows Terminal follows, with the
 * digits of the key map of VTE (docs/architecture/terminals.md, "Control
 * keys"): `@`, the letters, `` ` `` and `[\]^_{|}~` give 0x00 to 0x1F, the
 * space gives NUL, the digits 2 to 8 give NUL, ESC, FS, GS, RS, US and DEL,
 * `/` gives US, and `?` gives DEL. Another character, such as `1`, `9` or
 * `0`, has none.
 */
export function controlCharacter(character: string): string | undefined {
  if (character.length !== 1) return
  const code = character.charCodeAt(0)
  if (code >= 0x40 && code <= 0x7e) return String.fromCharCode(code & 0x1f)
  if (character >= '2' && character <= '8') return digitControls[code - 0x32]
  return { ' ': '\x00', '/': '\x1f', '?': '\x7f' }[character]
}

/**
 * The bytes of a key with Ctrl for a program while no keyboard mode is on:
 * the control character of the character that the keyboard rule gives, and
 * with Alt on Windows, ESC before it. A key of the number row with no control
 * character sends the character that the layout prints, as libX11 and
 * Windows Terminal do: Ctrl+1 and Ctrl+9 send `1` and `9`. Ctrl+0 sends
 * nothing: on Windows and Linux it resets the zoom of the terminal, as in
 * Windows Terminal and GNOME Terminal (`terminalKeyTarget`). A
 * character that is not ASCII counts only by the letter or the digit of its
 * position, as Windows Terminal falls back to the virtual key of a letter or
 * a digit: a letter of Korean, and a digit of French AZERTY. xterm.js reads
 * these keys by their key codes, and sends nothing for Ctrl+1, Ctrl+2,
 * Ctrl+9 and Ctrl+?. Another key with no control character, a named
 * key, a dead key, a key of an IME and the text of AltGr give none, and
 * xterm.js takes them. Windows can give AltGr as Ctrl+Alt, so with Alt only
 * a letter makes a control character, as in `chord`.
 */
export function controlKey(event: KeyPress, platform: Platform) {
  if (!event.ctrlKey || event.metaKey || event.key === 'Dead') return
  if (event.altKey && platform !== 'windows') return
  const key = shortcutKey(event, platform)
  if (
    !key ||
    (!/^[\x20-\x7e]$/.test(event.key) && !/^[a-z0-9]$/.test(key)) ||
    (event.altKey && !/^[a-z]$/.test(key))
  )
    return
  const bytes =
    controlCharacter(key) ??
    (/^Digit[1-9]$/.test(event.code ?? '') && [...event.key].length === 1
      ? event.key
      : undefined)
  return bytes && (event.altKey ? '\x1b' : '') + bytes
}
