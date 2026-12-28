import { useEffect, useRef } from 'react'
import type { Menu } from '@/shared/api'
import { formatShortcut, type Platform } from '@/shared/lib'
import {
  closeMenus,
  focusOrigin,
  LastFocus,
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarSubmenu,
  MenubarTrigger,
} from '@/shared/ui'
import { keyOwner } from '../../model/command-input'
import { runEditAction } from '../edit-action'

interface MenuBarProps {
  menus: Menu[]
  platform: Platform
  onFileOpen?: () => void
  onCommand: (id: string) => void
}

/**
 * The menu bar of the title bar on Windows and Linux. `F10`, or `Alt`
 * pressed and released alone, gives it the focus, and Escape gives the focus
 * back to the element that had it before, where the edit items act. In the
 * menu bar, these keys give the focus back too, and in an open menu, they
 * close the menu, which gives the focus back. A terminal and a dialog keep
 * them, by the rule of `keyOwner`.
 */
export function MenuBar({
  menus,
  platform,
  onCommand,
  onFileOpen,
}: MenuBarProps) {
  const root = useRef<HTMLDivElement>(null)
  // The menu bar stays for the life of the window, so it keeps the element
  // only weakly: a closed editor leaves memory.
  const before = useRef(new LastFocus<Element>())
  const escape = useRef(false)
  const remember = () => {
    const active = focusOrigin()
    // The popup is in a portal outside the menu bar.
    if (
      root.current?.contains(active) ||
      active?.closest('[data-slot="menubar-content"]')
    )
      return
    if (active) before.current.remember(active)
    else before.current.forget()
  }
  const back = () => {
    const element = before.current.recall()
    return element instanceof HTMLElement &&
      element !== document.body &&
      element.isConnected
      ? element
      : true
  }
  // The focus leaves the menu bar for the element that had it before.
  const leave = (target: EventTarget | null) => {
    const focus = back()
    if (focus !== true) focus.focus()
    else if (target instanceof HTMLElement) target.blur()
  }

  useEffect(() => {
    const enter = () => {
      remember()
      root.current
        ?.querySelector<HTMLElement>('[data-slot="menubar-trigger"]')
        ?.focus()
    }
    const plain = (event: KeyboardEvent) =>
      !event.ctrlKey && !event.shiftKey && !event.metaKey
    // The window gives the focus to the menu bar. As in the menus of
    // Windows and GTK, the menu bar gives the focus back, and an open menu
    // closes and gives the focus back.
    const act = (event: KeyboardEvent) => {
      const owner = keyOwner(event, platform)
      if (!owner) return
      event.preventDefault()
      if (owner === 'window') enter()
      else if (owner === 'menubar') leave(event.target)
      else closeMenus()
    }
    let altAlone = false
    const down = (event: KeyboardEvent) => {
      altAlone =
        event.key === 'Alt' && plain(event) && !!keyOwner(event, platform)
      if (event.key === 'F10' && !event.altKey && plain(event)) act(event)
    }
    // Each other key ends Alt alone, also a key that its handler stops before
    // it reaches the window, such as Alt+Z in the editor, and so does a press
    // of the pointer, such as Alt+click, which opens a file to the side or
    // adds a cursor.
    const other = (event: KeyboardEvent) => {
      if (event.key !== 'Alt') altAlone = false
    }
    const press = () => {
      altAlone = false
    }
    const up = (event: KeyboardEvent) => {
      if (event.key === 'Alt' && altAlone && plain(event)) act(event)
      altAlone = false
    }
    window.addEventListener('keydown', other, true)
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', other, true)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [platform])

  const renderItems = (items: Menu['items']): React.ReactNode =>
    items.map((item, index) => {
      if (item.kind === 'separator')
        return <MenubarSeparator key={`separator-${index}`} />
      if (item.kind === 'edit')
        return (
          <MenubarItem
            key={item.action}
            onClick={() =>
              runEditAction(item.action, before.current.recall() ?? null)
            }
          >
            {item.name}
          </MenubarItem>
        )
      if (item.kind === 'system') return null
      if (item.kind === 'submenu')
        return (
          <MenubarSubmenu
            key={item.id}
            name={item.name}
            disabled={!item.enabled}
          >
            {renderItems(item.items)}
          </MenubarSubmenu>
        )
      return (
        <MenubarItem
          key={item.id}
          disabled={!item.enabled}
          onClick={() => onCommand(item.id)}
        >
          <span className="flex-1 truncate">{item.name}</span>
          {item.shortcut && (
            <span className="text-xs text-muted-foreground">
              {formatShortcut(item.shortcut, platform)}
            </span>
          )}
        </MenubarItem>
      )
    })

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
        leave(target)
      }}
    >
      {menus.map((menu) => (
        <MenubarMenu
          key={menu.label}
          onOpenChange={(open, details) => {
            if (open && menu.label === 'File') onFileOpen?.()
            // Escape closes the popup first. A second Escape leaves the bar.
            escape.current = details.reason === 'escape-key'
          }}
        >
          <MenubarTrigger className="@max-xs/titlebar:px-1">
            {menu.label}
          </MenubarTrigger>
          <MenubarContent finalFocus={() => escape.current || back()}>
            {renderItems(menu.items)}
          </MenubarContent>
        </MenubarMenu>
      ))}
    </Menubar>
  )
}
