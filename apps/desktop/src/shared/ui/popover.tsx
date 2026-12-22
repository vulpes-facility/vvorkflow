import { renderPopup } from './popup'
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import { cn } from '@/shared/lib'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
} from 'react'

import { keepMovedFocus } from './final-focus'

/** Closes the popover of a content. */
const ClosePopover = createContext(() => {})

function Popover(props: Omit<PopoverPrimitive.Root.Props, 'actionsRef'>) {
  const actions = useRef<PopoverPrimitive.Root.Actions>(null)
  const close = useCallback(() => actions.current?.close(), [])
  return (
    <ClosePopover value={close}>
      <PopoverPrimitive.Root
        data-slot="popover"
        actionsRef={actions}
        {...props}
      />
    </ClosePopover>
  )
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

/**
 * The details of a control, anchored at it, over the layout
 * (docs/conventions/design.md, "Side bar views"). It is not modal. A browser page
 * hides while it is open, because a webview stays over the web UI.
 */
function PopoverContent({
  className,
  align = 'center',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  finalFocus,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset'
  >) {
  const owner = useId()
  const close = useContext(ClosePopover)
  const popup = useRef<HTMLDivElement>(null)
  // A focus that goes out of the popover, and not to its trigger, closes it:
  // the palette, a dialog, a menu, or a region that a shortcut such as F6
  // moved the focus to. Base UI closes the popover on Tab, but not when the
  // other layer takes the focus first.
  useEffect(() => {
    const leave = ({ target }: FocusEvent) => {
      const element = popup.current
      if (
        element &&
        target instanceof Element &&
        !element.contains(target) &&
        target.getAttribute('aria-controls') !== element.id
      )
        close()
    }
    document.addEventListener('focusin', leave)
    return () => document.removeEventListener('focusin', leave)
  }, [close])
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          render={renderPopup}
          data-slot="popover-content"
          data-focus-owner={owner}
          className={cn(
            'z-50 flex max-h-(--available-height) w-max max-w-[min(var(--container-xs),var(--available-width))] origin-(--transform-origin) flex-col gap-2 overflow-y-auto rounded-md border border-border bg-popover p-3 text-ui wrap-anywhere text-popover-foreground shadow-overlay duration-(--vv-duration-fast) outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            className,
          )}
          finalFocus={keepMovedFocus(finalFocus, owner)}
          {...props}
          ref={popup}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

/**
 * The element that has the focus for the window: the active element, or, in a
 * popover, its trigger. The popover closes when another layer or region takes
 * the focus, so a layer gives the focus back to the trigger when it closes,
 * and F6 moves from the region of the trigger.
 */
function focusOrigin() {
  const active = document.activeElement
  const popover = active?.closest('[data-slot="popover-content"]')
  return (
    (popover?.id &&
      document.querySelector(`[aria-controls="${CSS.escape(popover.id)}"]`)) ||
    active
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="popover-header"
      className={cn('flex flex-col gap-0.5', className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn('font-medium text-foreground', className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn('text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  focusOrigin,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
