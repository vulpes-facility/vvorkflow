import type { Terminal } from '@xterm/xterm'
import { readTerminalSelection, windowBlurEvent } from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'
import { legacyKeys, pointedFileLink, type FileLinkItem } from '@/shared/ui'
import { localKey } from '../../model/command-input'
import { controlKey, terminalKeyTarget } from '../../model/terminal-keys'
import { orderedPaste, type PasteCheck, type Send } from './ordered-paste'
import { remotePaste, type RemotePaste } from './remote-paste'
import { bindEditPaste } from './edit-paste'
import {
  filterPaste,
  pastePreview,
  pasteWarning,
  trimPaste,
  type PasteWarning,
} from '../../model/terminal-paste'
import { pastePathsEvent } from '../../model/os-drop'
import { wheelStep, zoomEvent } from '../../model/zoom'
import { terminalFindEvent } from '../../model/terminal-find'

function copy(terminal: Terminal, clear: boolean) {
  const text = terminal.getSelection()
  if (!text) return
  void navigator.clipboard
    ?.writeText(text)
    .then(() => {
      if (clear && terminal.getSelection() === text) terminal.clearSelection()
    })
    .catch(() => {})
}

export interface TerminalMenuRequest extends Point {
  target: HTMLTextAreaElement
  focusMenu: (element: HTMLDivElement | null) => void
  /**
   * The items of the file link under the pointer, which the menu shows
   * first, for a menu that the pointer opens.
   */
  link?: readonly FileLinkItem[]
  copy?: () => void
  paste?: () => void
  selectAll: () => void
  find?: () => void
}

type Point = Pick<MouseEvent, 'clientX' | 'clientY'>

/** The question before a paste that Windows Terminal warns about. */
export interface PasteWarningRequest {
  warning: PasteWarning
  /** The start of the text, which the question shows. */
  preview: string
  /** The input of the terminal, which takes the focus back. */
  target: HTMLTextAreaElement
}

function bindMouse(
  platform: Platform,
  terminal: Terminal,
  signal: AbortSignal,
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
      // Some hosts request a menu before the release that opens a link.
      if (platform !== 'macos' && event.ctrlKey && event.button === 0) return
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
      if (!event.shiftKey && terminal.modes.mouseTrackingMode !== 'none') return
      // Reserve right presses for the menu, including Shift in mouse mode.
      // Windows leaves the middle button to the terminal.
      const middle = event.button === 1 && platform !== 'windows'
      if (event.button !== 2 && !middle) return
      event.preventDefault()
      event.stopPropagation()
      if (middle) pasteSelection()
    },
    options,
  )
}

// Consume both halves of an interrupt key before the Win32 or Kitty
// keyboard can send either. Composition and copy shortcuts keep priority.
function cancelKeys(
  terminal: Terminal,
  signal: AbortSignal,
  interrupt: () => boolean,
) {
  let held: string | undefined
  const capture = (event: KeyboardEvent) => {
    const code = event.code || event.key
    if (event.type === 'keyup') {
      if (code !== held) return
      held = undefined
    } else if (!event.repeat || code !== held) {
      if (held === code) held = undefined
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey
      )
        return
      const escape = event.key === 'Escape' && !event.ctrlKey
      const ctrlC = event.ctrlKey && code === 'KeyC' && !terminal.hasSelection()
      if (!(escape || ctrlC) || !interrupt()) return
      held = code
    }
    event.preventDefault()
    event.stopPropagation()
  }
  for (const type of ['keydown', 'keyup'] as const)
    terminal.element?.addEventListener(type, capture, { capture: true, signal })
}

export function terminalBindings(
  platform: Platform,
  show: (request: TerminalMenuRequest) => void,
  ask: (request: PasteWarningRequest, signal: AbortSignal) => Promise<boolean>,
  zoom: (step: ZoomStep) => void,
  find?: () => void,
  remote?: RemotePaste,
) {
  return (
    terminal: Terminal,
    signal: AbortSignal,
    send: Send,
    commit: () => void,
  ) => {
    // Each paste, also of dropped paths, sends its text through the filter
    // of the system (docs/architecture/terminals.md, "Paste filter").
    const images = remote && remotePaste(platform, terminal, remote)
    const { paste, write, focusMenu, interrupt, disconnected, blur } =
      orderedPaste(
        terminal,
        signal,
        send,
        commit,
        (text) => filterPaste(text, platform),
        images?.failed,
      )
    if (remote) {
      const unsubscribe = remote.session.onInputReset?.(disconnected)
      if (unsubscribe)
        signal.addEventListener('abort', unsubscribe, { once: true })
      // WebKitGTK can report DOM blur after the clipboard reply.
      window.addEventListener(windowBlurEvent, blur, { signal })
      cancelKeys(terminal, signal, interrupt)
    }
    // On Windows a paste of the clipboard follows Windows Terminal: a text
    // of one line loses the white space at its end, and a paste of lines or
    // of more than 5 KiB asks first, before the filter (docs/architecture/
    // terminals.md, "Paste warnings"). A drop of paths is no paste of the
    // clipboard.
    const clipboard: PasteCheck | undefined =
      platform === 'windows'
        ? (text, bracketed, asked) => {
            const pasted = trimPaste(text, bracketed)
            const warning = pasteWarning(pasted, bracketed)
            if (!warning) return pasted
            return ask(
              {
                warning,
                preview: pastePreview(pasted),
                target: terminal.textarea!,
              },
              asked,
            ).then((yes) => (yes ? pasted : undefined))
          }
        : undefined
    // The paste of the WebView, from Ctrl+V, Ctrl+Shift+V and Shift+Insert
    // on Windows and from the Edit menu, goes in the order of the input too,
    // with the check and the filter. A local Mac keeps xterm's paste.
    if (platform !== 'macos' || images)
      terminal.element?.addEventListener(
        'paste',
        (event) => {
          const data = (event as ClipboardEvent).clipboardData
          event.preventDefault()
          event.stopPropagation()
          if (images)
            paste(() => images.read(event as ClipboardEvent), clipboard)
          else if (data)
            paste(async () => data.getData('text/plain'), clipboard)
        },
        { capture: true, signal },
      )
    // A drop of files from the system pastes their paths, in the order of
    // the other pastes.
    terminal.element?.closest('[data-drop-zone]')?.addEventListener(
      pastePathsEvent,
      (event) => {
        const { detail } = event as CustomEvent<string>
        paste(async () => detail)
      },
      { signal },
    )
    // A zoom command of the window zooms the terminal with the focus
    // (docs/architecture/terminals.md, "Zoom").
    const root = terminal.element?.closest('[data-terminal]')
    root?.addEventListener(
      zoomEvent,
      (event) => zoom((event as CustomEvent<ZoomStep>).detail),
      { signal },
    )
    // Find, by its key, its menu item or the palette, opens the find of the
    // terminal of the active tab (docs/architecture/terminals.md, "Find").
    if (find) root?.addEventListener(terminalFindEvent, find, { signal })
    // Windows Terminal zooms with Ctrl and the wheel the terminal under the
    // pointer, a step for each notch. A program that reads the mouse gets the
    // wheel with Ctrl, and Shift makes no zoom, as in
    // `ControlInteractivity::MouseWheel` of Windows Terminal; nor do Alt and
    // the Windows key.
    if (platform === 'windows')
      root?.addEventListener(
        'wheel',
        (event) => {
          if (
            !(event instanceof WheelEvent) ||
            !event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            event.metaKey ||
            terminal.modes.mouseTrackingMode !== 'none'
          )
            return
          event.preventDefault()
          event.stopPropagation()
          const step = wheelStep(event)
          if (step) zoom(step)
        },
        { capture: true, passive: false, signal },
      )
    function pasteSelection() {
      if (platform === 'linux') {
        paste(() => readTerminalSelection(true))
      } else {
        const text = terminal.getSelection()
        if (text) paste(async () => text)
      }
    }
    const read = images
      ? () => images.read()
      : platform === 'linux'
        ? () => readTerminalSelection(false)
        : () => navigator.clipboard.readText()
    function pasteFromMenu() {
      // On Windows, Enter copies a selection instead of submitting.
      if (platform === 'windows') terminal.clearSelection()
      paste(read, clipboard)
    }
    if (images) bindEditPaste(terminal.textarea!, pasteFromMenu, signal)
    function menu(point: Point, link?: readonly FileLinkItem[]) {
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
        focusMenu,
        link,
        copy: terminal.hasSelection()
          ? run(() => copy(terminal, false))
          : undefined,
        paste:
          terminal.options.disableStdin ||
          (platform !== 'linux' && !navigator.clipboard)
            ? undefined
            : run(pasteFromMenu),
        selectAll: run(() => terminal.selectAll()),
        find: find && run(find),
      })
    }
    bindMouse(platform, terminal, signal, pasteSelection, (point) =>
      menu(point, pointedFileLink(terminal)),
    )
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (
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
      // line endings and bracketed paste on that event, and on Windows the
      // queue takes it first, with the check and the filter.
      if (target === 'paste' || (platform === 'macos' && target === 'copy'))
        return false
      if (target === 'selection' || target === 'clipboard') {
        event.preventDefault()
        if (target === 'selection') pasteSelection()
        else paste(read)
        return false
      }
      if (target === 'selectAll') {
        event.preventDefault()
        terminal.selectAll()
        return false
      }
      if (target === 'find') {
        event.preventDefault()
        if (!event.repeat) find?.()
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
      // Registered shortcuts have already run in the window capture phase.
      // The keyboard modes send these keys themselves.
      // A control key ends the IME edit first, as a paste does: the program
      // gets the syllable, then the control character.
      const data = controlKey(event, platform)
      if (data && legacyKeys(terminal)) {
        event.preventDefault()
        commit()
        terminal.input(data)
        return false
      }
      // A Command key of no command makes no input on macOS.
      if (platform === 'macos') return target !== 'workbench' || !event.metaKey
      return true
    })
    return write
  }
}
