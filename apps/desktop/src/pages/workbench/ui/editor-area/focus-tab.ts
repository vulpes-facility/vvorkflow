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

/**
 * A primary pointer press on a tab gives the keyboard focus to the content of
 * the tab in the same event, as in VS Code and Windows Terminal: the text input
 * of a terminal or an editor, or else the content area. The tab does not keep
 * the focus.
 *
 * WebView2 decides whether the IME takes a key from the focus that the page
 * reported last. While the tab, which is not editable, has the focus, the IME
 * is off, and a busy page can give such a key to a text input later as a Latin
 * letter. So the focus goes from one text input to the next in the event of
 * the press, and the keys after it go through the IME.
 */
export function focusContentOnPress(
  tab: HTMLElement,
  panel: () => IDockviewPanel | undefined,
  signal: AbortSignal,
) {
  let pressed = false
  function give() {
    pressed = false
    const target = panel()
    if (!target) return
    // Dockview activates a pressed tab one frame later. The content must be
    // visible now.
    target.api.setActive()
    focusContent(target)
  }
  tab.addEventListener(
    'pointerdown',
    (event) => {
      // Shift makes a floating group, and the close icon closes the tab.
      pressed =
        event.button === 0 &&
        !event.shiftKey &&
        !(
          event.target instanceof Element &&
          event.target.closest('[data-pointer-target]')
        )
    },
    { capture: true, signal },
  )
  // The press focuses the tab first.
  tab.addEventListener(
    'focus',
    () => {
      if (pressed) give()
    },
    { signal },
  )
  // A tab that already has the focus gets no focus event.
  tab.addEventListener(
    'click',
    () => {
      if (pressed && document.activeElement === tab) give()
      pressed = false
    },
    { signal },
  )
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
        ':is([data-tab-focus], [data-viewer-focus]):not([hidden] *)',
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
