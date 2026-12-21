import type { Menu } from '@base-ui/react/menu'
import { useEffect, useRef } from 'react'

type Actions = { current: Menu.Root.Actions | null }

/** The menus of the window that are open now. */
const openMenus = new Set<Actions>()

/**
 * Closes each open menu, as a press outside it does. Each menu then gives
 * the focus back to the element where it opened.
 */
export function closeMenus() {
  for (const menu of [...openMenus]) menu.current?.close()
}

/**
 * The props of a Base UI menu root that keep the menu in the open menus
 * while it is open. `onOpenChange` is the handler of the menu itself.
 */
export function useOpenMenu<Details>(
  onOpenChange: ((open: boolean, details: Details) => void) | undefined,
) {
  const actionsRef = useRef<Menu.Root.Actions>(null)
  useEffect(
    () => () => {
      openMenus.delete(actionsRef)
    },
    [],
  )
  return {
    actionsRef,
    onOpenChange: (open: boolean, details: Details) => {
      if (open) openMenus.add(actionsRef)
      else openMenus.delete(actionsRef)
      onOpenChange?.(open, details)
    },
  }
}
