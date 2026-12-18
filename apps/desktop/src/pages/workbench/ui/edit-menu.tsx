import { useEffect, useRef, useState } from 'react'
import type { EditAction } from '@/shared/api'
import { formatShortcut, type Platform } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/shared/ui'
import { localKey } from '../model/command-input'
import { editNames } from '../model/menus'
import { editTarget, runEditAction } from './edit-action'

const shortcuts: Record<EditAction, string> = {
  undo: 'mod+z',
  redo: 'mod+shift+z',
  cut: 'mod+x',
  copy: 'mod+c',
  paste: 'mod+v',
  selectAll: 'mod+a',
}

function keyboardPoint(target: HTMLElement) {
  const box = (target.closest('.cm-scroller') ?? target).getBoundingClientRect()
  return { clientX: box.left + 8, clientY: box.top + Math.min(box.height, 24) }
}

// An immediate Escape belongs to the menu, even before the next frame
// when Base UI normally moves focus out of the field in the dialog.
function focusMenu(popup: HTMLDivElement | null) {
  popup?.focus({ preventScroll: true })
}

/** One menu for the fields and editors, including fields in dialog portals. */
export function EditMenu({ platform }: { platform: Platform }) {
  const trigger = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<ReturnType<typeof editTarget>>(null)
  useEffect(() => {
    function open(event: MouseEvent | KeyboardEvent) {
      const keyboard = event instanceof KeyboardEvent
      if (keyboard) {
        const menuKey =
          event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)
        if (!menuKey || !localKey(event, event.key === 'F10')) return
      }
      const target = event.target
      if (
        event.defaultPrevented ||
        !(target instanceof Element) ||
        target.closest('.xterm')
      )
        return
      // Existing menus consume their events first. Empty areas have no menu.
      if (!keyboard) event.preventDefault()
      const next = editTarget(target)
      if (!next) return
      event.preventDefault()
      setMenu(next)
      // WebKit does not send contextmenu for the menu keys.
      const point = keyboard ? keyboardPoint(next.target) : event
      trigger.current?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: point.clientX,
          clientY: point.clientY,
        }),
      )
    }
    document.addEventListener('contextmenu', open)
    document.addEventListener('keydown', open)
    return () => {
      document.removeEventListener('contextmenu', open)
      document.removeEventListener('keydown', open)
    }
  }, [])
  function item(action: EditAction) {
    if (!menu) return null
    const keys =
      action === 'redo' && platform === 'windows' ? 'mod+y' : shortcuts[action]
    return (
      <ContextMenuItem
        disabled={!menu.enabled[action]}
        onClick={() => runEditAction(action, menu.target)}
      >
        <span className="flex-1">{editNames[action]}</span>
        <span aria-hidden className="text-xs text-muted-foreground">
          {formatShortcut(keys, platform)}
        </span>
      </ContextMenuItem>
    )
  }
  return (
    <ContextMenu
      onOpenChangeComplete={(open) => {
        if (!open) setMenu(null)
      }}
    >
      <ContextMenuTrigger ref={trigger} hidden />
      <ContextMenuContent ref={focusMenu} finalFocus={() => menu?.target}>
        {menu?.history && (
          <>
            {item('undo')}
            {item('redo')}
            <ContextMenuSeparator />
          </>
        )}
        {item('cut')}
        {item('copy')}
        {item('paste')}
        <ContextMenuSeparator />
        {item('selectAll')}
      </ContextMenuContent>
    </ContextMenu>
  )
}
