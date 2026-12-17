import type { Platform } from '@/shared/lib'

type KeyPress = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
> &
  Partial<
    Pick<KeyboardEvent, 'code' | 'isComposing' | 'keyCode' | 'getModifierState'>
  >

/**
 * The window sees keydown before xterm. Only a matching workbench command
 * can consume a workbench candidate. The rest reach the terminal.
 */
export function terminalKeyTarget(event: KeyPress, platform: Platform) {
  if (event.isComposing || event.keyCode === 229) return 'ime'
  if (platform === 'macos') return event.metaKey ? 'workbench' : 'terminal'
  if (event.metaKey || event.altKey) return 'terminal'
  const { ctrlKey, shiftKey } = event
  const key = event.key.toLowerCase()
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
  if (ctrlKey && shiftKey && /^[a-z]$/.test(key))
    return key === 'c' ? 'copy' : 'workbench'
  return 'terminal'
}

/** xterm leaves Ctrl+Shift letters to the host and treats Ctrl+Alt on
 * Windows as AltGr. Keep layout characters and dead keys in the browser. */
export function controlLetter(event: KeyPress) {
  if (
    !event.ctrlKey ||
    event.metaKey ||
    event.altKey === event.shiftKey ||
    event.getModifierState?.('AltGraph') ||
    !/^[a-z]$/i.test(event.key) ||
    (event.altKey && event.code !== 'Key' + event.key.toUpperCase())
  )
    return
  const code = event.key.toUpperCase().charCodeAt(0) - 64
  return (event.altKey ? '\x1b' : '') + String.fromCharCode(code)
}
