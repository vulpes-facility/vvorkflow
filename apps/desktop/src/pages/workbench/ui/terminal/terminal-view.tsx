import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { formatShortcut, readPixelToken, type Platform } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  TerminalSurface,
  type TerminalFind,
  type TerminalSurfaceProps,
} from '@/shared/ui'
import { shortcutOf } from '../../model/shortcuts'
import { windowsKeyboard } from '../../model/terminal-keys'
import {
  terminalBindings,
  type PasteWarningRequest,
  type TerminalMenuRequest,
} from './terminal-bindings'
import { PasteWarningDialog } from './paste-warning-dialog'
import { TerminalFindBar } from './terminal-find-bar'
import { zoomedFontSize, zoomTerminal, type ZoomStep } from '../../model/zoom'

/** The font size of the settings, or of the token when it has none. */
const fontSizeOf = (setting: number | undefined) =>
  setting ?? readPixelToken('--vv-terminal-font-size', 13)

/** The zoom of a terminal that is not at the font size of the settings. */
export interface TerminalZoom {
  fontSize: number
  reset: () => void
}

type PasteQuestion = PasteWarningRequest & {
  answer: (yes: boolean) => void
  open: boolean
}

export function TerminalView({
  platform,
  onZoom,
  ...props
}: Omit<
  TerminalSurfaceProps,
  | 'mac'
  | 'webgl'
  | 'description'
  | 'bindInput'
  | 'onFind'
  | 'children'
  | 'windowsKeyboard'
> & {
  platform: Platform
  /** Gets the zoom of the terminal after each change, or none at the setting. */
  onZoom?: (zoom: TerminalZoom | undefined) => void
}) {
  const mac = platform === 'macos'
  // The zoom of this terminal only, which the app does not keep, as the
  // standard terminals do not (docs/architecture/terminals.md, "Zoom").
  // The reducer reads the font size of the settings of the render that
  // takes the step, and its dispatch stays the same for the binding.
  // The keys of a hardware keyboard reach a session of an engine on Windows
  // as Windows Terminal sends them (docs/architecture/terminals.md).
  const windows = windowsKeyboard(props.session.folder)
  const base = fontSizeOf(props.fontSize)
  const [delta, zoom] = useReducer(
    (current: number, step: ZoomStep) => zoomTerminal(base, current, step),
    0,
  )
  const fontSize = delta ? zoomedFontSize(base, delta) : props.fontSize
  const reset = useCallback(() => zoom(0), [])
  const zoomChange = useRef(onZoom)
  useEffect(() => {
    zoomChange.current = onZoom
  })
  useEffect(() => {
    zoomChange.current?.(
      delta && fontSize !== undefined ? { fontSize, reset } : undefined,
    )
  }, [delta, fontSize, reset])
  useEffect(() => () => zoomChange.current?.(undefined), [])
  // The find of the terminal, and a new number for each request to open
  // its bar, or 0 while the bar is closed.
  const [find, setFind] = useState<TerminalFind>()
  const [findAsk, setFindAsk] = useState(0)
  const openFind = useCallback(() => setFindAsk((ask) => ask + 1), [])
  // The bar gives the focus back to the terminal before it leaves, so that
  // the IME of WebView2 follows the input of the terminal.
  const closeFind = () => {
    find?.clear()
    find?.focus()
    setFindAsk(0)
  }
  const trigger = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<TerminalMenuRequest>()
  const focusMenu = useCallback(
    (element: HTMLDivElement | null) => menu?.focusMenu(element),
    [menu],
  )
  const [asked, setAsked] = useState<PasteQuestion>()
  // The dialog closes through its own close path, which gives the focus
  // back to the terminal, and leaves after its close completes.
  const close = useCallback(
    (answer: PasteQuestion['answer']) =>
      setAsked((shown) =>
        shown?.answer === answer ? { ...shown, open: false } : shown,
      ),
    [],
  )
  // TerminalSurface keeps the live buffer while this binding stays the same.
  const bindInput = useMemo(
    () =>
      terminalBindings(
        platform,
        setMenu,
        // The queue aborts the question when it drops the paste.
        (request, signal) =>
          new Promise<boolean>((answer) => {
            setAsked({ ...request, answer, open: true })
            signal.addEventListener(
              'abort',
              () => {
                answer(false)
                close(answer)
              },
              { once: true },
            )
          }),
        zoom,
        openFind,
      ),
    [platform, close, zoom, openFind],
  )
  useLayoutEffect(() => {
    if (!menu) return
    trigger.current?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: menu.clientX,
        clientY: menu.clientY,
      }),
    )
  }, [menu])
  const modifier = mac ? 'mod' : 'mod+shift'
  return (
    <>
      <TerminalSurface
        {...props}
        fontSize={fontSize}
        mac={mac}
        webgl={mac || platform === 'windows'}
        bindInput={bindInput}
        description={`The terminal takes the Tab and F6 keys. Press ${formatShortcut(shortcutOf('show-explorer', platform) ?? '', platform)} to move the focus to the Explorer.`}
        onFind={setFind}
        windowsKeyboard={windows}
      >
        {find && findAsk > 0 && (
          <TerminalFindBar
            find={find}
            platform={platform}
            ask={findAsk}
            onClose={closeFind}
          />
        )}
      </TerminalSurface>
      {menu && (
        <ContextMenu
          onOpenChangeComplete={(open) => {
            if (!open) setMenu(undefined)
          }}
        >
          <ContextMenuTrigger hidden ref={trigger} />
          <ContextMenuContent
            ref={focusMenu}
            // Find gives the focus to its bar, which keeps it.
            finalFocus={() =>
              !document.activeElement?.closest('[data-terminal-find]') &&
              menu.target
            }
            // WebView2 sends another contextmenu to the popup on Menu keyup.
            onContextMenu={(event) => event.preventDefault()}
          >
            {/* The file link under the pointer comes first, as its menu (docs/architecture/terminals.md, "Links"). */}
            {menu.link?.map((item) => (
              <ContextMenuItem
                key={item.label}
                disabled={!item.run}
                onClick={item.run}
              >
                {item.label}
              </ContextMenuItem>
            ))}
            {!!menu.link?.length && <ContextMenuSeparator />}
            <ContextMenuItem disabled={!menu.copy} onClick={menu.copy}>
              <span className="flex-1">Copy</span>
              <span aria-hidden className="text-xs text-muted-foreground">
                {formatShortcut(modifier + '+c', platform)}
              </span>
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.paste} onClick={menu.paste}>
              <span className="flex-1">Paste</span>
              <span aria-hidden className="text-xs text-muted-foreground">
                {formatShortcut(modifier + '+v', platform)}
              </span>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={menu.selectAll}>
              Select all
            </ContextMenuItem>
            <ContextMenuSeparator />
            {menu.find && (
              <ContextMenuItem onClick={menu.find}>
                <span className="flex-1">Find</span>
                <span aria-hidden className="text-xs text-muted-foreground">
                  {formatShortcut(modifier + '+f', platform)}
                </span>
              </ContextMenuItem>
            )}
            <ContextMenuItem
              disabled={!props.session.clear}
              onClick={props.session.clear}
            >
              Clear terminal
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
      {asked && (
        <PasteWarningDialog
          request={asked}
          open={asked.open}
          onAnswer={(yes) => {
            asked.answer(yes)
            close(asked.answer)
          }}
          onClosed={() =>
            setAsked((shown) => (shown?.open ? shown : undefined))
          }
        />
      )}
    </>
  )
}
