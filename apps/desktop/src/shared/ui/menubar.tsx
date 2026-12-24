import { renderPopup } from './popup'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { Menubar as MenubarPrimitive } from '@base-ui/react/menubar'
import { cn } from '@/shared/lib'
import { useId, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { keepMovedFocus } from './final-focus'
import { useOpenMenu } from './open-menus'

/** A menu bar: a row of menus, with the menubar pattern of WAI-ARIA. */
function Menubar({ className, ...props }: MenubarPrimitive.Props) {
  return (
    <MenubarPrimitive
      data-slot="menubar"
      className={cn('flex items-center', className)}
      {...props}
    />
  )
}

function MenubarMenu({ onOpenChange, ...props }: MenuPrimitive.Root.Props) {
  const open = useOpenMenu(onOpenChange)
  return <MenuPrimitive.Root data-slot="menubar-menu" {...props} {...open} />
}

function MenubarTrigger({ className, ...props }: MenuPrimitive.Trigger.Props) {
  return (
    <MenuPrimitive.Trigger
      data-slot="menubar-trigger"
      className={cn(
        'flex h-row cursor-default items-center rounded-sm px-2 text-ui text-chrome-foreground outline-hidden select-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-accent-foreground',
        className,
      )}
      {...props}
    />
  )
}

function MenubarContent({
  className,
  finalFocus,
  submenu = false,
  ...props
}: MenuPrimitive.Popup.Props & { submenu?: boolean }) {
  const owner = useId()
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        side={submenu ? 'right' : 'bottom'}
        align="start"
        sideOffset={2}
      >
        <MenuPrimitive.Popup
          render={renderPopup}
          data-slot="menubar-content"
          data-focus-owner={owner}
          className={cn(
            'z-50 max-h-(--available-height) min-w-56 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-ui text-popover-foreground shadow-overlay outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            className,
          )}
          finalFocus={keepMovedFocus(finalFocus, owner)}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

const itemClass =
  'flex h-row cursor-default items-center gap-6 rounded-sm px-2 outline-hidden select-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:text-muted-foreground'

function MenubarSubmenu({
  name,
  disabled,
  children,
}: {
  name: string
  disabled: boolean
  children: ReactNode
}) {
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger
        disabled={disabled}
        className={cn(
          itemClass,
          'data-popup-open:bg-accent data-popup-open:text-accent-foreground',
        )}
      >
        <span className="flex-1">{name}</span>
        <ChevronRight aria-hidden className="size-4" />
      </MenuPrimitive.SubmenuTrigger>
      <MenubarContent submenu className="max-w-(--available-width)">
        {children}
      </MenubarContent>
    </MenuPrimitive.SubmenuRoot>
  )
}

/**
 * A menu item: a row of at least 24 px, highlighted with opaque colors. The
 * highlight is faint, so the keyboard focus also has the ring (SC 1.4.11).
 */
function MenubarItem({ className, ...props }: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      data-slot="menubar-item"
      className={cn(itemClass, className)}
      {...props}
    />
  )
}

function MenubarSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="menubar-separator"
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  )
}

export {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarSubmenu,
  MenubarTrigger,
}
