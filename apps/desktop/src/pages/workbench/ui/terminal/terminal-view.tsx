import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatShortcut, type Platform } from '@/shared/lib'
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

export function TerminalView({
  platform,
  ...props
}: Omit<TerminalSurfaceProps, 'mac' | 'webgl' | 'description' | 'bindInput'> & {
  platform: Platform
}) {
  const mac = platform === 'macos'
  const trigger = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<TerminalMenuRequest>()
  const focusMenu = useCallback(
    (element: HTMLDivElement | null) => menu?.focusMenu(element),
    [menu],
  )
  const [asked, setAsked] = useState<
    PasteWarningRequest & { answer: (yes: boolean) => void }
  >()
  // TerminalSurface keeps the live buffer while this binding stays the same.
  const bindInput = useMemo(
    () =>
      terminalBindings(
        platform,
        setMenu,
        (request) =>
          new Promise<boolean>((answer) => setAsked({ ...request, answer })),
      ),
    [platform],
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
          </ContextMenuContent>
        </ContextMenu>
      )}
      {asked && (
        <PasteWarningDialog
          request={asked}
          onAnswer={(yes) => {
            asked.answer(yes)
            setAsked(undefined)
          }}
        />
      )}
    </>
  )
}
