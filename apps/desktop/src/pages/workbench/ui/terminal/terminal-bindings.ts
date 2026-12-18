import type { Terminal } from '@xterm/xterm'
import { readTerminalSelection } from '@/shared/api'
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

function bindMouse(
  platform: Platform,
  terminal: Terminal,
  signal: AbortSignal,
  paste: ReturnType<typeof orderedPaste>['paste'],
  pasteSelection: () => void,
) {
  const host = terminal.element!
  const options = { capture: true, signal }
  host.addEventListener(
    'contextmenu',
    (event) => {
      if (event.button !== 2) return
      if (
        platform !== 'windows' &&
        (event.shiftKey || terminal.modes.mouseTrackingMode === 'none')
      )
        return
      event.preventDefault()
      event.stopPropagation()
    },
    options,
  )
  // WebKitGTK dispatches a second paste on mouseup, even in a mouse
  // reporting program. Keep the release event for the program.
  if (platform === 'linux')
    host.addEventListener(
      'mouseup',
      (event) => {
        if (event.button === 1) event.preventDefault()
      },
      options,
    )
  host.addEventListener(
    'mousedown',
    (event) => {
      const windows = platform === 'windows'
      if (event.button !== (windows ? 2 : 1)) return
      if (!event.shiftKey && terminal.modes.mouseTrackingMode !== 'none') return
      event.preventDefault()
      event.stopPropagation()
      if (!windows) pasteSelection()
      else if (terminal.hasSelection()) copy(terminal, true, event.shiftKey)
      else if (navigator.clipboard) paste(() => navigator.clipboard.readText())
    },
    options,
  )
}

function bind(platform: Platform) {
  return (
    terminal: Terminal,
    signal: AbortSignal,
    send: Send,
    commit: () => void,
  ) => {
    const { paste, write } = orderedPaste(terminal, signal, send, commit)
    function pasteSelection() {
      if (platform === 'linux') {
        paste(() => readTerminalSelection(true))
      } else {
        const text = terminal.getSelection()
        if (text) paste(async () => text)
      }
    }
    bindMouse(platform, terminal, signal, paste, pasteSelection)
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const target = terminalKeyTarget(event, platform)
      // Preserve xterm's handling of the IME process key.
      if (target === 'ime') return event.keyCode === 229
      // Let the browser dispatch a single paste event. xterm handles
      // line endings and bracketed paste on that event.
      if (target === 'paste' || (platform === 'macos' && target === 'copy'))
        return false
      if (target === 'selection' || target === 'clipboard') {
        event.preventDefault()
        if (target === 'selection') pasteSelection()
        else paste(() => readTerminalSelection(false))
        return false
      }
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
      if (platform === 'macos') return target !== 'workbench'
      if (platform === 'linux' && event.altKey) return true
      // Registered shortcuts have already run in the window capture phase.
      const data = controlLetter(event)
      if (data && !terminal.modes.win32InputMode) {
        event.preventDefault()
        terminal.input(data)
        return false
      }
      return true
    })
    return write
  }
}

export const terminalBindings = {
  windows: bind('windows'),
  macos: bind('macos'),
  linux: bind('linux'),
}
