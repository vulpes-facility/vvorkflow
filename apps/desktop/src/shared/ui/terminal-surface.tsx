import { FitAddon } from '@xterm/addon-fit'
import { ImageAddon } from '@xterm/addon-image'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  windowHasFocus,
  type TerminalSession,
  type TerminalSink,
} from '@/shared/api'
import { primaryModifier, readColorToken, readToken } from '@/shared/lib'
import { defaultTerminalFontSize } from '@/shared/text-size'
import { webUrl } from '../lib/paths/web-address'
import { Button } from './button'
import { bridgeHangulComposition } from './hangul-composition'
import { terminalFind, type TerminalFind } from './terminal-find'
import { terminalFit, watchTerminalFocus } from './terminal-fit'
import {
  focusForTyping,
  refocus,
  terminalInput,
  type TerminalInput,
} from './terminal-input'
import { holdKeyUps, windowsKeys } from './terminal-keyboard'
import {
  blockHyperlink,
  fileUrlTarget,
  hyperlinkPreview,
  pointAt,
  linkFiles,
  linkWebAddresses,
  tapWebLinks,
  type FileLinkActions,
} from './terminal-links'
import { limitRepeat } from './terminal-repeat'

/** The theme of the terminal, from the color tokens of the current scheme. */
function terminalTheme(): ITheme {
  return {
    background: readColorToken('--terminal'),
    foreground: readColorToken('--terminal-foreground'),
    cursor: readColorToken('--terminal-cursor'),
    cursorAccent: readColorToken('--terminal'),
    selectionBackground: readColorToken('--terminal-selection'),
    selectionForeground: readColorToken('--terminal-selection-foreground'),
    selectionInactiveBackground: readColorToken('--terminal-selection'),
    black: readColorToken('--ansi-black'),
    red: readColorToken('--ansi-red'),
    green: readColorToken('--ansi-green'),
    yellow: readColorToken('--ansi-yellow'),
    blue: readColorToken('--ansi-blue'),
    magenta: readColorToken('--ansi-magenta'),
    cyan: readColorToken('--ansi-cyan'),
    white: readColorToken('--ansi-white'),
    brightBlack: readColorToken('--ansi-bright-black'),
    brightRed: readColorToken('--ansi-bright-red'),
    brightGreen: readColorToken('--ansi-bright-green'),
    brightYellow: readColorToken('--ansi-bright-yellow'),
    brightBlue: readColorToken('--ansi-bright-blue'),
    brightMagenta: readColorToken('--ansi-bright-magenta'),
    brightCyan: readColorToken('--ansi-bright-cyan'),
    brightWhite: readColorToken('--ansi-bright-white'),
  }
}

type SendInput = (data: string, binary: boolean) => void

export interface TerminalSurfaceProps {
  fontFamily?: string
  fontSize?: number
  lineHeight?: number
  scrollback?: number
  cursorStyle?: 'block' | 'bar' | 'underline'
  session: TerminalSession
  mac?: boolean
  webgl?: boolean
  readOnly?: boolean
  /** Drop input while the connection recovers, without closing the IME. */
  pauseInput?: boolean
  description: string
  bindInput?: (
    terminal: Terminal,
    signal: AbortSignal,
    send: SendInput,
    commitComposition: () => void,
  ) => SendInput
  /** Gets each title that the program sets. */
  onTitleChange?: (title: string) => void
  /** Gets the end of the shell, after the terminal shows it. */
  onEnd?: () => void
  /** Keeps the text of the terminal for screen readers. */
  screenReaderMode?: boolean
  /**
   * Opens a web hyperlink that the program writes (OSC 8) outside the app,
   * such as in the browser. Without it, such a link does nothing.
   */
  onOpenLink?: (url: string) => void
  /**
   * Touch slop in CSS pixels. A tap on a web address in the output gives it to
   * `onOpenLink`, as on a phone, where a touch screen has no modifier key.
   * A tap elsewhere focuses the terminal input. Without this option,
   * a web address opens only on a click with the modifier.
   */
  tapSlop?: number
  /**
   * Checks and opens the files that the program names: a file hyperlink
   * (OSC 8) or a path in its output. Without it, neither is a link.
   */
  fileLinks?: (tracksMouse: () => boolean) => FileLinkActions
  /**
   * Gets the find of the terminal after the terminal opens, and undefined
   * when the terminal closes. Without it, the terminal has no find.
   */
  onFind?: (find: RefObject<TerminalFind | undefined> | undefined) => void
  /**
   * Gets the input of the terminal for the keys of the page, and undefined
   * when the terminal closes.
   */
  onInput?: (input: TerminalInput | undefined) => void
  /**
   * The keyboard modes of Windows Terminal 1.25: win32 input records
   * (DECSET 9001) and the Kitty keyboard protocol, for a session in ConPTY
   * that gets the keys of a hardware keyboard. The page decides it; without
   * it, the terminal sends the keys as Terminal.app and GNOME Terminal do.
   */
  windowsKeyboard?: boolean
  /** The content over the terminal, such as its find bar. */
  children?: ReactNode
}

/**
 * An xterm.js terminal in the colors of the design tokens.
 */
export function TerminalSurface({
  session,
  mac = false,
  webgl = false,
  readOnly = false,
  pauseInput = false,
  description,
  bindInput,
  onTitleChange,
  onEnd,
  screenReaderMode = false,
  fontFamily,
  fontSize,
  lineHeight,
  scrollback = 5000,
  cursorStyle = 'block',
  onOpenLink,
  tapSlop,
  fileLinks,
  onFind,
  onInput,
  windowsKeyboard = false,
  children,
}: TerminalSurfaceProps) {
  const [problem, setProblem] = useState<string>()
  const [preview, setPreview] = useState<ReturnType<typeof hyperlinkPreview>>()
  const host = useRef<HTMLDivElement>(null)
  // The terminal stays when the mode changes: only its option changes.
  const terminalRef = useRef<Terminal | undefined>(undefined)
  // Appearance changes must preserve the live terminal and its subscription.
  const appearance = useRef({
    fontFamily,
    fontSize,
    lineHeight,
    scrollback,
    cursorStyle,
  })
  const refresh = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    appearance.current = {
      fontFamily,
      fontSize,
      lineHeight,
      scrollback,
      cursorStyle,
    }
    refresh.current?.()
  }, [fontFamily, fontSize, lineHeight, scrollback, cursorStyle])
  useEffect(() => {
    session.setScrollback?.(scrollback)
  }, [session, scrollback])
  const readerMode = useRef(screenReaderMode)
  useEffect(() => {
    readerMode.current = screenReaderMode
    if (terminalRef.current)
      terminalRef.current.options.screenReaderMode = screenReaderMode
  }, [screenReaderMode])
  const endedRef = useRef(false)
  const paused = useRef(pauseInput)
  const finishComposition = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    // End an offline composition while the write gate is still closed.
    // Setting disableStdin instead makes the textarea read-only, dismisses
    // the soft keyboard and changes the size of the terminal.
    if (paused.current && !pauseInput) finishComposition.current?.()
    paused.current = pauseInput
  }, [pauseInput])
  const blocked = useRef(readOnly)
  useEffect(() => {
    blocked.current = readOnly || !!problem
    if (terminalRef.current)
      terminalRef.current.options.disableStdin =
        endedRef.current || blocked.current
  }, [readOnly, problem])
  const hint = useId()

  const bindPreview = useCallback((node: HTMLDivElement | null) => {
    const element = host.current
    if (!node || !element) return
    // Only a long address needs a tab stop for keyboard scrolling.
    if (node.scrollHeight > node.clientHeight) node.tabIndex = 0
    // Win32 and Kitty can send the release too. Keep the closing key until
    // it comes up, even when the address has already left the screen.
    const keys = new AbortController()
    let held = false
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      const up = event.type === 'keyup'
      if (up && !held) return
      if (held && !up && !event.repeat) return keys.abort()
      // The pointer can enter a link while another control has the focus.
      // That control still needs the first Escape.
      if (!held && !element.contains(document.activeElement))
        return setPreview(undefined)
      event.preventDefault()
      event.stopPropagation()
      if (up) return keys.abort()
      held = true
      setPreview(undefined)
    }
    const options = { capture: true, signal: keys.signal }
    element.addEventListener(
      'focusout',
      ({ relatedTarget }) => {
        if (!(relatedTarget instanceof Node && element.contains(relatedTarget)))
          setPreview(undefined)
      },
      options,
    )
    window.addEventListener('keydown', escape, options)
    window.addEventListener('keyup', escape, options)
    window.addEventListener(
      'blur',
      () => {
        keys.abort()
        setPreview(undefined)
      },
      { signal: keys.signal },
    )
    return () => {
      if (!held) keys.abort()
      if (node === document.activeElement) terminalRef.current?.focus()
    }
  }, [])
  // The terminal stays when the parent gives another function.
  const titleChange = useRef(onTitleChange)
  useEffect(() => {
    titleChange.current = onTitleChange
  })
  const shellEnd = useRef(onEnd)
  useEffect(() => {
    shellEnd.current = onEnd
  })
  const openLink = useRef(onOpenLink)
  useEffect(() => {
    openLink.current = onOpenLink
  })
  const files = useRef<FileLinkActions | undefined>(undefined)
  useEffect(() => {
    files.current = fileLinks?.(() => {
      const terminal = terminalRef.current
      return !!terminal && terminal.modes.mouseTrackingMode !== 'none'
    })
  }, [fileLinks])
  const findChange = useRef(onFind)
  useEffect(() => {
    findChange.current = onFind
  })
  const inputChange = useRef(onInput)
  useEffect(() => {
    inputChange.current = onInput
  })

  useEffect(() => {
    const element = host.current
    if (!element) return
    const activates = (event: MouseEvent) => primaryModifier(event, mac)
    // Read the font from the token: a hidden panel is detached, and a
    // detached element has no computed font.
    function options() {
      const next = appearance.current
      const mono = readToken('--vv-font-mono', 'monospace')
      return {
        fontFamily: next.fontFamily
          ? next.fontFamily + ', ' + mono
          : readToken('--vv-terminal-font-family', mono),
        fontSize: next.fontSize ?? defaultTerminalFontSize(),
        lineHeight:
          next.lineHeight ??
          Number(readToken('--vv-terminal-line-height', '1.2')),
        cursorStyle: next.cursorStyle,
        scrollback: next.scrollback,
      }
    }
    // The latest hover of a hyperlink, whose check may answer late.
    const pointing = { current: 0 }
    const terminal = new Terminal({
      ...options(),
      // Raise the contrast of each color that a program picks (WCAG 2.2 SC 1.4.3).
      minimumContrastRatio: 4.5,
      // A blinking cursor is motion that does not stop (WCAG 2.2 SC 2.2.2).
      cursorBlink: false,
      allowProposedApi: true,
      disableStdin: blocked.current,
      theme: terminalTheme(),
      screenReaderMode: readerMode.current,
      // A hyperlink of the program opens on Command+click on macOS, as in
      // iTerm2 and Terminal.app, and on Ctrl+click elsewhere, as in Windows
      // Terminal and GNOME Terminal. File links follow the same setting as
      // paths in plain text (docs/architecture/terminals.md, "Links").
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(event, uri) {
          if (!activates(event)) return
          const file = fileUrlTarget(uri)
          if (file) {
            files.current?.open(file, links.folder())
            return
          }
          const url = webUrl(uri)
          if (url) openLink.current?.(url)
        },
        hover(event, uri) {
          const file = fileUrlTarget(uri)
          const act = files.current
          const ask = ++pointing.current
          if (!file) {
            if (openLink.current)
              setPreview(hyperlinkPreview(terminal, event, uri))
            return
          }
          // The menu of a `file:` hyperlink, as of a file link in plain text.
          if (!act) return
          void act
            .check(file, links.folder())
            .catch(() => undefined)
            .then((checked) => {
              if (ask === pointing.current) pointAt(terminal, checked?.menu)
            })
        },
        leave() {
          pointing.current++
          setPreview(undefined)
          pointAt(terminal, undefined)
        },
      },
    })
    const hyperlinks = terminal.parser.registerOscHandler(8, blockHyperlink)
    // xterm.js takes the link of a provider only after each provider before
    // it answers, and the file links wait for the engine, so the web
    // addresses come first.
    const web = linkWebAddresses(terminal, () => openLink.current, activates)
    const links = linkFiles(
      terminal,
      session.folder ?? '',
      () => files.current,
      activates,
    )
    // ConPTY asks for win32 input records (DECSET 9001), and its programs can
    // ask for the Kitty keyboard protocol, as in Windows Terminal 1.25.
    // Terminal.app and GNOME Terminal have neither. The page tells which.
    const records = windowsKeyboard && windowsKeys(terminal)
    terminalRef.current = terminal
    const fit = new FitAddon()
    let hidden = false
    const grid = terminalFit(
      session,
      () =>
        !hidden &&
        !document.hidden &&
        !endedRef.current &&
        element.isConnected &&
        windowHasFocus(),
    )
    terminal.loadAddon(fit)
    terminal.loadAddon(new Unicode11Addon())
    terminal.unicode.activeVersion = '11'
    const repeat = limitRepeat(terminal)
    // Bound the three image protocols separately for each open surface.
    terminal.loadAddon(
      new ImageAddon({
        storageLimit: 32,
        pixelLimit: 8_000_000,
        sixelSizeLimit: 8 * 1024 * 1024,
        iipSizeLimit: 8 * 1024 * 1024,
        kittySupport: true,
        kittySizeLimit: 8 * 1024 * 1024,
      }),
    )

    const find = findChange.current && terminalFind(terminal)
    // A parent can retain its last rendered state after unmount.
    const findRef: RefObject<TerminalFind | undefined> = { current: find }

    const bindings = new AbortController()
    // The scheme changes the class of the root, so follow it.
    const scheme = new MutationObserver(() => {
      terminal.options.theme = terminalTheme()
      find?.refresh()
    })
    scheme.observe(document.documentElement, { attributeFilter: ['class'] })

    endedRef.current = false
    const direct: SendInput = (data, binary) => {
      if (
        data &&
        !disposed &&
        !endedRef.current &&
        !blocked.current &&
        !paused.current
      )
        session.write?.(data, binary)
    }
    const keyUps = records ? holdKeyUps(direct) : undefined
    const send = keyUps?.send ?? direct
    let write = send
    // The keys of the page go as the keys of the keyboard go, after the IME
    // ends the syllable that it composes. Until the terminal opens, nothing
    // is composed.
    let commit = () => {}
    // A soft keyboard composes until its field loses the focus, and a press
    // on the toolbar does not end the composition. The browser ends it on
    // blur, which sends the syllable once, and the IME starts again with no
    // composition on focus, so that its next key does not commit the
    // syllable again (docs/architecture/android.md). The program gets no
    // focus report of this cycle.
    let cycling = false
    function endComposition() {
      const textarea = terminal.textarea
      if (
        !textarea ||
        document.activeElement !== textarea ||
        !terminal.element?.querySelector('.composition-view.active')
      )
        return commit()
      refocus(textarea, commit, (on) => (cycling = on))
    }
    finishComposition.current = endComposition
    inputChange.current?.(
      terminalInput(endComposition, (data) => terminal.input(data)),
    )
    // xterm emits onUserInput immediately before onData for keys, IME,
    // paste and mouse reports. onData alone cannot tell a pasted reply
    // from a real one. If the private event goes away, preserve all input.
    const core = (
      terminal as unknown as {
        _core?: {
          coreService?: {
            onUserInput?: (listener: () => void) => { dispose(): void }
          }
        }
      }
    )._core?.coreService
    let userInput = false
    let passive = false
    const user = core?.onUserInput?.(() => {
      userInput = true
      if (!paused.current) grid.activate()
    })
    // A screen restore sets the modes of the program again. When it sets the
    // focus mode (1004), xterm.js reports the focus at once, though the focus
    // did not change: drop that one report (docs/architecture/terminals.md).
    let restoring = false
    let restoredFocusMode = false
    const focusMode = terminal.parser.registerCsiHandler(
      { prefix: '?', final: 'h' },
      (params) => {
        if (restoring && params.includes(1004)) restoredFocusMode = true
        return false
      },
    )
    const input = terminal.onData((data) => {
      const typed = userInput
      userInput = false
      const focusReport = data === '\x1b[I' || data === '\x1b[O'
      if (cycling && focusReport) return
      if (restoredFocusMode && focusReport) {
        restoredFocusMode = false
        return
      }
      // Focus reports and Win32 modifier-only keys lack the user flag.
      if (
        passive &&
        user &&
        !typed &&
        data !== '\x1b[I' &&
        data !== '\x1b[O' &&
        !data.endsWith('_')
      )
        return
      write(data, false)
    })
    const binary = terminal.onBinary((data) => write(data, true))
    const title = terminal.onTitleChange((text) => titleChange.current?.(text))
    // resize() flushes queued writes, except when an image is still decoding.
    // Drain the old grid first and keep later bytes out of that flush.
    let disposed = false
    let resized = Promise.resolve()
    let queuedPassive = false
    function output(
      data: string | Uint8Array,
      done?: () => void,
      nextPassive = false,
    ) {
      void resized.then(() => {
        if (disposed) return
        // xterm can still be decoding a previous frame. Change the reply
        // role in its write queue, before it parses the first new frame.
        if (queuedPassive !== nextPassive) {
          queuedPassive = nextPassive
          terminal.write('', () => {
            passive = nextPassive
          })
        }
        terminal.write(data, done)
      })
    }
    function takeSize(columns: number, rows: number, reset = false) {
      grid.reported(columns, rows)
      resized = new Promise<void>((resolve) => {
        output('', () => {
          terminal.resize(columns, rows)
          if (reset) terminal.reset()
          resolve()
        })
      })
    }
    function fitHost() {
      const size = fit.proposeDimensions()
      if (!size || Number.isNaN(size.cols) || Number.isNaN(size.rows)) return
      if (endedRef.current || !session.resize) {
        if (size.cols !== terminal.cols || size.rows !== terminal.rows)
          terminal.resize(size.cols, size.rows)
        return
      }
      // Use the same cell metrics as FitAddon, independent of the size
      // that another client set and of rounding on the current screen.
      const cell = terminal.dimensions?.css.cell
      if (!cell?.width || !cell.height) return
      grid.measure(
        size.cols,
        size.rows,
        Math.round(cell.width * size.cols),
        Math.round(cell.height * size.rows),
      )
    }

    // Take the output from the start. Until the terminal opens, its buffer
    // keeps the output, within the scrollback limit.
    let opened = false
    const sink: TerminalSink = {
      // An alert in the PTY stream can split an escape sequence.
      inputError: setProblem,
      screen(columns, rows, bytes, done) {
        takeSize(columns, rows, true)
        output('', () => {
          restoring = true
        })
        output(bytes, () => {
          restoring = false
          restoredFocusMode = false
          done()
          if (opened) grid.activate()
        })
      },
      output,
      resize: takeSize,
      clear: () => {
        if (!endedRef.current && terminal.buffer.active.type === 'normal') {
          terminal.clearSelection()
          terminal.clear()
        }
      },
      end(code, signal) {
        endedRef.current = true
        setProblem(undefined)
        terminal.options.disableStdin = true
        const how =
          signal !== null
            ? `signal ${signal}`
            : code !== null
              ? `code ${code}`
              : 'no code'
        output(`\r\n\x1b[2m[The shell ended with ${how}.]\x1b[22m\r\n`)
        shellEnd.current?.()
      },
    }
    const unsubscribe = session.subscribe(sink)

    // Open only with the real font and a visible host: the font sets the
    // width of the cells, and a hidden host has no size to fit.
    let fontReady = false
    let webglEnabled = webgl
    let renderer: WebglAddon | undefined
    // Only a terminal that shows holds a WebGL context: a page has at most
    // 16, and Chromium takes the oldest from a terminal that shows.
    function releaseRenderer() {
      renderer?.dispose()
      renderer = undefined
    }
    function restoreDomRenderer() {
      releaseRenderer()
      if (
        !disposed &&
        element?.isConnected &&
        element.clientWidth &&
        element.clientHeight
      )
        fitHost()
    }
    function loadRenderer() {
      if (!webglEnabled || renderer) return
      // WebGL draws block and box characters to the cell edges. Disposing
      // the add-on restores xterm's DOM renderer on the same live buffer.
      try {
        renderer = new WebglAddon()
        renderer.onContextLoss(restoreDomRenderer)
        terminal.loadAddon(renderer)
      } catch {
        restoreDomRenderer()
      }
    }

    function tabWhilePaused(event: KeyboardEvent) {
      if (blocked.current && event.key === 'Tab') event.stopPropagation()
    }

    function openWhenReady() {
      if (disposed || opened || !fontReady || !element) return
      if (!element.isConnected || !element.clientWidth || !element.clientHeight)
        return
      opened = true
      attached.disconnect()
      terminal.open(element)
      if (tapSlop !== undefined)
        tapWebLinks(
          terminal,
          element,
          tapSlop,
          () => openLink.current,
          bindings.signal,
        )
      if (find) findChange.current?.(findRef)
      // A paused terminal must let Tab reach the resume button.
      element.addEventListener('keydown', tabWhilePaused, true)
      loadRenderer()
      watchTerminalFocus(
        terminal.textarea,
        document,
        grid.activate,
        bindings.signal,
      )
      terminal.textarea?.setAttribute('data-tab-focus', '')
      terminal.textarea?.setAttribute('aria-describedby', hint)
      commit = bridgeHangulComposition(terminal, bindings.signal)
      write = bindInput?.(terminal, bindings.signal, send, commit) ?? send
      fitHost()
    }
    // A terminal that does not show, such as in a hidden tab, takes no
    // output and holds no renderer. When it shows, the session sends its
    // screen, and the terminal takes a renderer again.
    function hide() {
      releaseRenderer()
      if (hidden) return
      hidden = true
      setPreview(undefined)
      session.setShown?.(sink, false)
    }
    function show() {
      if (!hidden) return
      hidden = false
      session.setShown?.(sink, true)
      if (opened) loadRenderer()
    }
    // A hidden tab has no size; a fit would squeeze the grid to 2 columns.
    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (!width || !height) return hide()
      // In a scaled webview Chromium can report a physical canvas smaller
      // than xterm's drawing buffer, clipping whole rows of text.
      const pixels = entry.devicePixelContentBoxSize?.[0]
      if (
        pixels &&
        (Math.abs(pixels.inlineSize - width * window.devicePixelRatio) > 1 ||
          Math.abs(pixels.blockSize - height * window.devicePixelRatio) > 1)
      ) {
        webglEnabled = false
        if (renderer) return restoreDomRenderer()
      }
      const becameVisible = hidden
      show()
      if (!opened) return openWhenReady()
      fitHost()
      if (becameVisible) grid.activate()
    })
    resize.observe(element)
    // The observer reports no size for a host that does not show at the start.
    if (!element.isConnected || !element.clientWidth || !element.clientHeight)
      hide()
    // A terminal that the user selects must have its input before the next
    // key (docs/architecture/terminals.md). So open in the task that shows the
    // host, not at the next frame, when the resize observer reports it.
    const attached = new MutationObserver(openWhenReady)
    attached.observe(document, { childList: true, subtree: true })
    // The load of a font that is already loaded ends before the next task.
    // Do not use document.fonts.check(): WebKit also counts a font that still
    // loads with font-display: swap, and the cells then take the fallback size.
    let generation = 0
    function loadFont() {
      generation += 1
      const current = generation
      const next = options()
      void document.fonts
        .load(next.fontSize + 'px ' + next.fontFamily)
        .catch(() => [])
        .then(() => {
          if (disposed || current !== generation) return
          terminal.options = next
          fontReady = true
          if (!opened) openWhenReady()
          else if (
            !hidden &&
            element?.isConnected &&
            element.clientWidth &&
            element.clientHeight
          )
            fitHost()
        })
    }
    refresh.current = loadFont
    loadFont()

    return () => {
      disposed = true
      setPreview(undefined)
      refresh.current = undefined
      keyUps?.dispose()
      element.removeEventListener('keydown', tabWhilePaused, true)
      bindings.abort()
      unsubscribe()
      scheme.disconnect()
      resize.disconnect()
      attached.disconnect()
      user?.dispose()
      focusMode.dispose()
      if (find) {
        findRef.current = undefined
        find.dispose()
        findChange.current?.(undefined)
      }
      finishComposition.current = undefined
      inputChange.current?.(undefined)
      hyperlinks.dispose()
      web.dispose()
      links.dispose()
      input.dispose()
      binary.dispose()
      title.dispose()
      repeat.dispose()
      // Shrink the backing ring before resetting both buffers. clear()
      // alone keeps the rows outside the logical length of the ring.
      terminal.options.scrollback = 0
      terminal.reset()
      // A reset updates the public view of the newly active normal
      // buffer. Refresh the cached view of the alternate buffer too.
      // The minifier drops an unused property read without Reflect.get.
      Reflect.get(terminal.buffer, 'alternate')
      terminal.dispose()
      terminalRef.current = undefined
    }
  }, [session, mac, windowsKeyboard, webgl, hint, bindInput, tapSlop])

  return (
    <div
      data-terminal
      data-drop-zone="terminal"
      // A drop of paths quotes them for the shell that the engine tells.
      data-shell={session.shell}
      className="relative h-full min-h-0 bg-terminal py-1 pl-3 font-mono"
    >
      <div ref={host} className="h-full" />
      {/* Keep the address inside the screen (ILinkHandler.hover). Include
          the boundary pixel of the row above, as xterm.js does. Stop mouse
          events before xterm.js records a new cell or sends a report. */}
      {preview &&
        createPortal(
          <div
            ref={bindPreview}
            role="region"
            aria-label="Link address"
            dir="ltr"
            className="xterm-hover absolute z-10 max-h-1/3 max-w-sm translate-y-px cursor-default overflow-auto overscroll-contain rounded-md border border-border bg-popover px-2 py-1 text-xs wrap-anywhere whitespace-normal text-popover-foreground shadow-overlay outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            style={preview.style}
            onMouseDownCapture={(event) => {
              event.stopPropagation()
              if (event.currentTarget.tabIndex < 0) event.preventDefault()
            }}
            onMouseMoveCapture={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
          >
            {preview.url}
          </div>,
          preview.screen,
          preview.url,
        )}
      {children}
      {problem && (
        <div className="absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-center gap-2 bg-chrome p-2 font-sans text-ui text-foreground">
          <span role="alert" className="min-w-0 flex-1">
            {problem}
          </span>
          <Button
            className="min-h-12"
            disabled={readOnly || pauseInput}
            onClick={() => {
              session.resumeInput?.()
              if (terminalRef.current) focusForTyping(terminalRef.current)
            }}
          >
            Resume input
          </Button>
        </div>
      )}
      <p id={hint} hidden>
        {description}
      </p>
    </div>
  )
}
