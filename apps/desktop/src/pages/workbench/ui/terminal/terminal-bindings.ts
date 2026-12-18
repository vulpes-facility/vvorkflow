import type { Terminal } from '@xterm/xterm'
import { readTerminalSelection } from '@/shared/api'
import type { Platform } from '@/shared/lib'
import { localKey } from '../../model/command-input'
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

export interface TerminalMenuRequest extends Point {
  target: HTMLTextAreaElement
  copy?: () => void
  paste?: () => void
  selectAll: () => void
}

type Point = Pick<MouseEvent, 'clientX' | 'clientY'>

function bindMouse(
  platform: Platform,
  terminal: Terminal,
  signal: AbortSignal,
  paste: ReturnType<typeof orderedPaste>['paste'],
  pasteSelection: () => void,
  menu: (point: Point) => void,
) {
  const host = terminal.element!
  const options = { capture: true, signal }
  host.addEventListener(
    'contextmenu',
    (event) => {
      event.preventDefault()
      event.stopPropagation()
      // Some hosts request a menu before the release that opens a Linux link.
      if (platform === 'linux' && event.ctrlKey && event.button === 0) return
      if (event.shiftKey || terminal.modes.mouseTrackingMode === 'none')
        menu(event)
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
      // On macOS, xterm sends Shift+right click to a mouse-aware program.
      // The menu owns this press on both macOS and Linux.
      if (!windows && event.button === 2 && event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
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

export function terminalBindings(
  platform: Platform,
  show: (request: TerminalMenuRequest) => void,
) {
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
    function menu(point: Point) {
      if (platform === 'windows') return
      const read =
        platform === 'linux'
          ? () => readTerminalSelection(false)
          : () => navigator.clipboard.readText()
      // Let the menu finish its click before paste takes focus. Keep the
      // clipboard read in the user gesture and on this terminal only.
      const run = (action: () => void) => () =>
        queueMicrotask(() => {
          if (!signal.aborted && terminal.textarea?.getClientRects().length)
            action()
        })
      show({
        clientX: point.clientX,
        clientY: point.clientY,
        target: terminal.textarea!,
        copy: terminal.hasSelection()
          ? run(() => copy(terminal, false))
          : undefined,
        paste:
          terminal.options.disableStdin ||
          (platform === 'macos' && !navigator.clipboard)
            ? undefined
            : run(() => paste(read)),
        selectAll: run(() => terminal.selectAll()),
      })
    }
    bindMouse(platform, terminal, signal, paste, pasteSelection, menu)
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (
        platform !== 'windows' &&
        (event.key === 'ContextMenu' || event.key === 'F10') &&
        localKey(event, event.key === 'F10')
      ) {
        event.preventDefault()
        event.stopPropagation()
        const box = terminal.textarea!.getBoundingClientRect()
        menu({ clientX: box.left, clientY: box.bottom })
        return false
      }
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
