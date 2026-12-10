import { useEffect } from 'react'
import type { Platform } from '@/shared/lib'
import { isDialogKey } from './dialog-keys'
import { views, type ViewId } from './views'

/**
 * Shows a view of the side bar and moves the focus into it when the user
 * presses its shortcut, as in VS Code, and opens or closes the side bar on
 * `mod+B`, but not from a dialog. The shortcut of the Explorer is also the
 * way out of a terminal, which gives F6 to its program.
 */
export function useViewShortcuts(
  platform: Platform,
  focusView: (view: ViewId) => void,
  toggleSideBar: () => void,
) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = platform === 'macos' ? event.metaKey : event.ctrlKey
      if (!mod || event.altKey || isDialogKey(event)) return
      const key = event.key.toLowerCase()
      if (!event.shiftKey && key === 'b') {
        event.preventDefault()
        toggleSideBar()
        return
      }
      if (!event.shiftKey) return
      const view = views.find(
        (candidate) => candidate.shortcut === `mod+shift+${key}`,
      )
      if (!view) return
      event.preventDefault()
      focusView(view.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [platform, focusView, toggleSideBar])
}
