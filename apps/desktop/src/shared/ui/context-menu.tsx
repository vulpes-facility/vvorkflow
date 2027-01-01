import { renderPopup } from './popup'
import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu'
import { cn } from '@/shared/lib'
import { ChevronRight } from 'lucide-react'
import type { FileLinkItem } from './terminal-links'
import { createContext, useContext, useId, useState, useEffect } from 'react'

import { keepMovedFocus } from './final-focus'
import { useOpenMenu } from './open-menus'

function ContextMenu({
  onOpenChange,
  ...props
}: ContextMenuPrimitive.Root.Props) {
  const open = useOpenMenu(onOpenChange)
  return (
    <ContextMenuPrimitive.Root data-slot="context-menu" {...props} {...open} />
  )
}

/** The elements that take the focus when the pointer presses them. */
const FOCUSABLE =
  'a[href], button, input, select, textarea, [contenteditable], [tabindex]'

function ContextMenuTrigger({
  className,
  onMouseDown,
  ...props
}: ContextMenuPrimitive.Trigger.Props) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn('select-none', className)}
      // A press that opens the menu on a part that cannot take the focus
      // keeps the focus where it is, so that the menu gives it back there
      // when it closes (WCAG 2.2 SC 2.4.3). Without this, the browser moves
      // the focus to the body.
      onMouseDown={(event) => {
        const opens =
          event.button === 2 || (event.button === 0 && event.ctrlKey)
        if (opens && !(event.target as Element).closest(FOCUSABLE))
          event.preventDefault()
        onMouseDown?.(event)
      }}
      {...props}
    />
  )
}

// A submenu closes with the parent and shares its focus return target.
const FocusOwner = createContext<string | undefined>(undefined)

function ContextMenuContent({
  children,
  anchor,
  className,
  align = 'start',
  alignOffset = 4,
  side = 'right',
  sideOffset = 0,
  finalFocus,
  ...props
}: ContextMenuPrimitive.Popup.Props &
  Pick<
    ContextMenuPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset' | 'anchor'
  >) {
  const id = useId()
  const owner = useContext(FocusOwner) ?? id
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        anchor={anchor}
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <ContextMenuPrimitive.Popup
          render={renderPopup}
          data-slot="context-menu-content"
          data-focus-owner={owner}
          className={cn(
            'z-50 max-h-(--available-height) min-w-40 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-ui text-popover-foreground shadow-overlay outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            className,
          )}
          finalFocus={keepMovedFocus(finalFocus, owner)}
          {...props}
        >
          <FocusOwner value={owner}>{children}</FocusOwner>
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}

const itemStyle =
  'flex h-row cursor-default items-center gap-2 rounded-sm px-2 outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:text-muted-foreground'

/**
 * A menu item: a row of at least 24 px, highlighted with opaque colors. The
 * highlight is faint, so the keyboard focus also has the ring (SC 1.4.11).
 */
function ContextMenuItem({
  className,
  ...props
}: ContextMenuPrimitive.Item.Props) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(itemStyle, className)}
      {...props}
    />
  )
}

function ContextMenuSeparator({
  className,
  ...props
}: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  )
}

function FileMenuItem({ item }: { item: FileLinkItem }) {
  const { chooser, label, run } = item
  return chooser && run ? (
    <Chooser key={chooser.key} chooser={chooser} label={label} run={run} />
  ) : (
    <ContextMenuItem disabled={!run} onClick={run}>
      {label}
    </ContextMenuItem>
  )
}

function Chooser(props: Required<FileLinkItem>) {
  const { chooser, label } = props
  if (!chooser.submenu) return <Choices {...props} />
  return (
    <ContextMenuPrimitive.SubmenuRoot>
      <ContextMenuPrimitive.SubmenuTrigger className={itemStyle}>
        <span className="flex-1">{label}</span>
        <ChevronRight aria-hidden className="size-4" />
      </ContextMenuPrimitive.SubmenuTrigger>
      <ContextMenuContent alignOffset={-4}>
        <Choices {...props} />
      </ContextMenuContent>
    </ContextMenuPrimitive.SubmenuRoot>
  )
}

// On macOS, probe the remote file only when the submenu opens to list
// its handlers. The Linux menu checks the portal.
function Choices({ chooser, label, run }: Required<FileLinkItem>) {
  const [load] = useState(() => chooser.load)
  const [apps, setApps] = useState<Awaited<ReturnType<typeof load>> | null>()
  useEffect(() => {
    let current = true
    void load().then(
      (items) => {
        if (current) setApps(items)
      },
      () => {
        if (current) setApps(null)
      },
    )
    return () => {
      current = false
    }
  }, [load])
  if (apps === null)
    return (
      <ContextMenuItem disabled>
        {chooser.submenu
          ? 'Apps unavailable'
          : 'Open with… (desktop portal unavailable)'}
      </ContextMenuItem>
    )
  if (!chooser.submenu)
    return (
      <ContextMenuItem disabled={!apps} onClick={run}>
        {label}
      </ContextMenuItem>
    )
  if (!apps) return <ContextMenuItem disabled>Finding apps…</ContextMenuItem>
  return (
    <>
      {apps.map((app) => (
        <ContextMenuItem key={app.key} onClick={app.run}>
          {app.label}
        </ContextMenuItem>
      ))}
      {!!apps.length && <ContextMenuSeparator />}
      <ContextMenuItem onClick={run}>Other…</ContextMenuItem>
    </>
  )
}

export {
  FileMenuItem,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
}
