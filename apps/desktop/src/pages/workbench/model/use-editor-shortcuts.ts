import type { DockviewApi } from 'dockview-react'
import { useEffect } from 'react'
import type { Platform } from '@/shared/lib'
import type { CloseGuard } from './close-guard'
import { isDialogKey } from './dialog-keys'

/**
 * Closes the active tab of the editor area on `mod+W`, through the guard,
 * which asks first for unsaved edits. It is the keyboard way to close a tab,
 * because the close icon of a tab is a pointer target only. It does nothing
 * from a dialog.
 */
export function useEditorShortcuts(
  platform: Platform,
  editor: () => DockviewApi | undefined,
  guard: CloseGuard,
) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = platform === 'macos' ? event.metaKey : event.ctrlKey
      if (
        !mod ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== 'w' ||
        isDialogKey(event)
      )
        return
      const panel = editor()?.activePanel
      if (!panel) return
      event.preventDefault()
      guard.close([panel])
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [platform, editor, guard])
}
