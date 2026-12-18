import type { Terminal } from '@xterm/xterm'
import type { Platform } from '@/shared/lib'
import { controlLetter, terminalKeyTarget } from '../../model/terminal-keys'
import { orderedPaste, type Send } from './ordered-paste'

function copy(terminal: Terminal, clear: boolean, singleLine = false) {
  const text = terminal.getSelection()
  if (!text) return
  void navigator.clipboard
    ?.writeText(singleLine ? text.replace(/\r?\n/g, '') : text)
    .then(() => {
      if (clear && terminal.getSelection() === text) terminal.clearSelection()
    })
    .catch(() => {})
}

function windowsClipboard(
  terminal: Terminal,
  signal: AbortSignal,
  send: Send,
  commit: () => void,
) {
  const { paste, write } = orderedPaste(terminal, signal, send, commit)
  const host = terminal.element!
  const options = { capture: true, signal }
  host.addEventListener(
    'contextmenu',
    (event) => {
      if (event.button !== 2) return
      event.preventDefault()
      event.stopPropagation()
    },
    options,
  )
  host.addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 2) return
      if (!event.shiftKey && terminal.modes.mouseTrackingMode !== 'none') return
      event.preventDefault()
      event.stopPropagation()
      if (terminal.hasSelection()) copy(terminal, true, event.shiftKey)
      else if (navigator.clipboard) paste(() => navigator.clipboard.readText())
    },
    options,
  )
  return write
}

function bind(platform: Platform) {
  return (
    terminal: Terminal,
    signal: AbortSignal,
    send: Send,
    commit: () => void,
  ) => {
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const target = terminalKeyTarget(event, platform)
      // Preserve xterm's handling of the IME process key.
      if (target === 'ime') return event.keyCode === 229
      // Let the browser dispatch a single paste event. xterm handles
      // line endings and bracketed paste on that event.
      if (target === 'paste') return false
      if (target === 'selectAll') {
        event.preventDefault()
        terminal.selectAll()
        return false
      }
      if (target === 'clear' && terminal.hasSelection()) {
        event.preventDefault()
        terminal.clearSelection()
        return false
      }
      if (
        target === 'copy' &&
        (terminal.hasSelection() ||
          platform === 'linux' ||
          event.key === 'Insert' ||
          event.shiftKey)
      ) {
        event.preventDefault()
        if (!event.repeat) copy(terminal, platform === 'windows')
        return false
      }
      if (platform !== 'windows') return target !== 'workbench'
      // Registered shortcuts have already run in the window capture phase.
      const data = controlLetter(event)
      if (data && !terminal.modes.win32InputMode) {
        event.preventDefault()
        terminal.input(data)
        return false
      }
      return true
    })
    return platform === 'windows'
      ? windowsClipboard(terminal, signal, send, commit)
      : send
  }
}

export const terminalBindings = {
  windows: bind('windows'),
  macos: bind('macos'),
  linux: bind('linux'),
}
