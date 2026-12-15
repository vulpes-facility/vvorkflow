import type { IDockviewPanel } from 'dockview-react'
import { hasModal } from '../../model/command-input'
import { tabStop } from '../../model/use-region-shortcuts'

/** Give a user-opened tab the keyboard, without activating the window. */
export function focusTab(panel: IDockviewPanel) {
  // Let the opening menu or palette return focus before moving it.
  let frame = requestAnimationFrame(move)
  const closing = new MutationObserver(() => {
    if (document.querySelector(popup)) return
    closing.disconnect()
    frame = requestAnimationFrame(move)
  })
  const popup =
    '[data-closed]:is([data-slot="dialog-content"], [data-slot="context-menu-content"], [data-slot="menubar-content"])'
  function move() {
    if (document.querySelector(popup)) {
      closing.observe(document.body, { childList: true, subtree: true })
      return
    }
    stop()
    focusContent(panel)
  }
  function stop() {
    closing.disconnect()
    cancelAnimationFrame(frame)
    document.removeEventListener('pointerdown', stop, true)
    document.removeEventListener('keydown', stop, true)
  }
  document.addEventListener('pointerdown', stop, true)
  document.addEventListener('keydown', stop, true)
}

/** Hold focus in the panel until its content is ready. During a preview
 * request the button being replaced must not receive focus again. */
export function focusContent(panel: IDockviewPanel, replacing?: HTMLElement) {
  if (!panel.api.isActive || !panel.api.isVisible || hasModal()) return
  const root = panel.view.content.element
  if (!root.isConnected) return
  const target = () => {
    const element =
      root.querySelector<HTMLElement>(
        '[data-tab-focus], [data-viewer-focus]',
      ) ??
      (root.querySelector('[data-await-editor]') ? undefined : tabStop(root))
    return element === replacing ? undefined : element
  }

  // Keep focus in the panel while a file loads or xterm waits for fonts.
  // Leaving the panel cancels the handoff, even if the read finishes later.
  const ready = target()
  if (ready) return ready.focus({ preventScroll: true })
  root.tabIndex = -1
  root.focus({ preventScroll: true })
  if (document.activeElement !== root) return
  const observer = new MutationObserver(() => {
    if (panel.api.isActive && document.activeElement === root)
      target()?.focus({ preventScroll: true })
    else observer.disconnect()
  })
  root.addEventListener('blur', () => observer.disconnect(), { once: true })
  observer.observe(root, { childList: true, subtree: true })
}
