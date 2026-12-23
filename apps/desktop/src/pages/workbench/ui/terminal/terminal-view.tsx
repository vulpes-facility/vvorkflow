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
  type TerminalSurfaceProps,
} from '@/shared/ui'
import { shortcutOf } from '../../model/shortcuts'
import {
  terminalBindings,
  type PasteWarningRequest,
  type TerminalMenuRequest,
} from './terminal-bindings'
import { PasteWarningDialog } from './paste-warning-dialog'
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
}: Omit<TerminalSurfaceProps, 'mac' | 'webgl' | 'description' | 'bindInput'> & {
  platform: Platform
  /** Gets the zoom of the terminal after each change, or none at the setting. */
  onZoom?: (zoom: TerminalZoom | undefined) => void
}) {
  const mac = platform === 'macos'
  // The zoom of this terminal only, which the app does not keep, as the
  // standard terminals do not (docs/architecture/terminals.md, "Zoom").
  // The reducer reads the font size of the settings of the render that
  // takes the step, and its dispatch stays the same for the binding.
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
      ),
    [platform, close, zoom],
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
      />
      {menu && (
        <ContextMenu
          onOpenChangeComplete={(open) => {
            if (!open) setMenu(undefined)
          }}
        >
          <ContextMenuTrigger hidden ref={trigger} />
          <ContextMenuContent
            ref={focusMenu}
            finalFocus={() => menu.target}
            // WebView2 sends another contextmenu to the popup on Menu keyup.
            onContextMenu={(event) => event.preventDefault()}
          >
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
