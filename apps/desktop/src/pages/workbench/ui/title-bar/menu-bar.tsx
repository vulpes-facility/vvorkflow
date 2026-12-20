import { useEffect, useRef } from 'react'
import type { Menu } from '@/shared/api'
import { formatShortcut, type Platform } from '@/shared/lib'
import {
  focusOrigin,
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarTrigger,
} from '@/shared/ui'
import { commandKey, hasModal } from '../../model/command-input'
import { runEditAction } from '../edit-action'

interface MenuBarProps {
  menus: Menu[]
  platform: Platform
  onCommand: (id: string) => void
}

/**
 * The menu bar of the title bar on Windows and Linux. `F10`, or `Alt`
 * pressed and released alone, gives it the focus, and Escape gives the focus
 * back to the element that had it before, where the edit items act. A
 * terminal keeps `F10` for its program.
 */
export function MenuBar({ menus, platform, onCommand }: MenuBarProps) {
  const root = useRef<HTMLDivElement>(null)
  const before = useRef<Element | null>(null)
  const escape = useRef(false)
  const remember = () => {
    const active = focusOrigin()
    // The popup is in a portal outside the menu bar.
    if (
      !root.current?.contains(active) &&
      !active?.closest('[data-slot="menubar-content"]')
    )
      before.current = active
  }
  const back = () =>
    before.current instanceof HTMLElement &&
    before.current !== document.body &&
    before.current.isConnected
      ? before.current
      : true

  useEffect(() => {
    const enter = () => {
      remember()
      root.current
        ?.querySelector<HTMLElement>('[data-slot="menubar-trigger"]')
        ?.focus()
    }
    const plain = (event: KeyboardEvent) =>
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.metaKey &&
      commandKey(event) &&
      !hasModal() &&
      !(event.target instanceof Element && event.target.closest('.xterm'))
    let altAlone = false
    const down = (event: KeyboardEvent) => {
      altAlone = event.key === 'Alt' && plain(event)
      if (event.key === 'F10' && !event.altKey && plain(event)) {
        event.preventDefault()
        enter()
      }
    }
    const up = (event: KeyboardEvent) => {
      if (event.key === 'Alt' && altAlone && plain(event)) {
        event.preventDefault()
        enter()
      }
      altAlone = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  return (
    <Menubar
      ref={root}
      aria-label="Menu"
      onPointerDownCapture={remember}
      onFocusCapture={remember}
      onKeyDown={(event) => {
        const target = event.target as Element
        if (
          event.key !== 'Escape' ||
          !target.matches('[data-slot="menubar-trigger"]')
        )
          return
        const focus = back()
        if (focus !== true) focus.focus()
        else if (target instanceof HTMLElement) target.blur()
      }}
    >
      {menus.map((menu) => (
        <MenubarMenu
          key={menu.label}
          onOpenChange={(_, details) => {
            // Escape closes the popup first. A second Escape leaves the bar.
            escape.current = details.reason === 'escape-key'
          }}
        >
          <MenubarTrigger className="@max-xs/titlebar:px-1">
            {menu.label}
          </MenubarTrigger>
          <MenubarContent finalFocus={() => escape.current || back()}>
            {menu.items.map((item, index) => {
              if (item.kind === 'separator')
                return <MenubarSeparator key={`separator-${index}`} />
              if (item.kind === 'edit')
                return (
                  <MenubarItem
                    key={item.action}
                    onClick={() => runEditAction(item.action, before.current)}
                  >
                    {item.name}
                  </MenubarItem>
                )
              if (item.kind === 'system') return null
              return (
                <MenubarItem
                  key={item.id}
                  disabled={!item.enabled}
                  onClick={() => onCommand(item.id)}
                >
                  <span className="flex-1">{item.name}</span>
                  {item.shortcut && (
                    <span className="text-xs text-muted-foreground">
                      {formatShortcut(item.shortcut, platform)}
                    </span>
                  )}
                </MenubarItem>
              )
            })}
          </MenubarContent>
        </MenubarMenu>
      ))}
    </Menubar>
  )
}
