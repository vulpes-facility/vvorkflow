import type { DockviewApi } from 'dockview-react'
import { useEffect } from 'react'
import type { Platform } from '@/shared/lib'
import type { CloseGuard } from './close-guard'
import { isDialogKey } from './dialog-keys'

/**
 * Closes the active tab of the editor area on `mod+W`, and on Windows and
 * Linux also on Ctrl+Shift+W, the key that a terminal leaves to the
 * workbench, through the guard, which asks first for unsaved edits and
 * terminals. It is the keyboard way to close a tab, because the close icon
 * of a tab is a pointer target only. It does nothing from a dialog.
 */
export function useEditorShortcuts(
  platform: Platform,
  editor: () => DockviewApi | undefined,
  guard: CloseGuard,
) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mac = platform === 'macos'
      const mod = mac ? event.metaKey : event.ctrlKey
      if (
        !mod ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        (mac ? event.ctrlKey : event.metaKey) ||
        (event.shiftKey && mac) ||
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
