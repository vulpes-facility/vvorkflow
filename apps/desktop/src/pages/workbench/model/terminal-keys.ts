import type { Platform } from '@/shared/lib'
import { shortcutKey, type KeyPress } from './shortcuts'

/**
 * The window sees keydown before xterm. Only a matching workbench command
 * can consume a workbench candidate. The rest reach the terminal.
 */
export function terminalKeyTarget(event: KeyPress, platform: Platform) {
  if (event.isComposing || event.keyCode === 229) return 'ime'
  const { ctrlKey, shiftKey, metaKey, altKey } = event
  // The text of AltGr has no key here, so it reaches the program as text.
  const key = shortcutKey(event, platform)?.toLowerCase() ?? ''
  // The terminals of the systems keep these keys for their tabs: Windows
  // Terminal Ctrl+Tab, GNOME Terminal Ctrl+PageUp and Ctrl+PageDown, and
  // Terminal.app Ctrl+Tab.
  if (ctrlKey && !metaKey && !altKey && /^(tab|pageup|pagedown)$/.test(key))
    return 'workbench'
  if (platform === 'macos') {
    if (!metaKey) return 'terminal'
    if (!ctrlKey && !altKey) {
      if (key === 'v') return shiftKey ? 'selection' : 'paste'
      if (key === 'c' && !shiftKey) return 'copy'
    }
    return 'workbench'
  }
  if (metaKey || altKey) return 'terminal'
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
  // Ctrl+Shift with a digit is no key of a program in a standard terminal;
  // Windows Terminal keeps it for its tabs too. The layout does not change
  // the digit, which the position gives.
  if (ctrlKey && shiftKey && /^[a-z1-9]$/.test(key))
    return key === 'c' ? 'copy' : 'workbench'
  return 'terminal'
}

/** xterm leaves Ctrl+Shift letters to the host and treats Ctrl+Alt on
 * Windows as AltGr. The keyboard rule keeps the text of AltGr and dead keys
 * in the browser, and gives the letter that the layout prints. */
export function controlLetter(event: KeyPress, platform: Platform) {
  const key = shortcutKey(event, platform)
  if (
    !event.ctrlKey ||
    event.metaKey ||
    event.altKey === event.shiftKey ||
    !key ||
    !/^[a-z]$/.test(key)
  )
    return
  const code = key.charCodeAt(0) - 96
  return (event.altKey ? '\x1b' : '') + String.fromCharCode(code)
}
