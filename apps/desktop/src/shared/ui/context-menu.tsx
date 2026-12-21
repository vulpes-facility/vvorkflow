import { renderPopup } from './popup'
import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu'
import { cn } from '@/shared/lib'
import { useId } from 'react'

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

function ContextMenuContent({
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
    'align' | 'alignOffset' | 'side' | 'sideOffset'
  >) {
  const owner = useId()
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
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
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}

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
      className={cn(
        'flex h-row cursor-default items-center gap-2 rounded-sm px-2 outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:text-muted-foreground',
        className,
      )}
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

export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
}
