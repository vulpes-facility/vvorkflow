import type { Platform } from '@/shared/lib'
import { terminalKeyTarget } from './terminal-keys'

/** Ignore input already handled by a control, or still owned by the IME. */
export function commandKey(event: KeyboardEvent, allowRepeat = false) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    (allowRepeat || !event.repeat)
  )
}

/** Local controls accept plain keys. Only navigation can auto-repeat. */
export function localKey(event: KeyboardEvent, shift = false) {
  return (
    commandKey(
      event,
      /^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(event.key),
    ) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event.shiftKey === shift
  )
}

/**
 * A modal dialog. A popover is a dialog that is not modal: it never blocks
 * the shortcuts of the window or the input of a terminal
 * (docs/conventions/design.md, "Side bar views").
 */
const modal =
  '[role="dialog"]:not([data-closed], [hidden], [data-slot="popover-content"]), [role="alertdialog"]:not([data-closed], [hidden]), dialog[open]'

/** Whether a modal dialog is open. */
export function hasModal() {
  return !!document.querySelector(modal)
}

/**
 * Whether a key goes to the window: to its shortcuts, to `F6`, and to `F10`
 * and `Alt` of the menu bar (docs/architecture/workbench.md, "Keyboard").
 * A key that a control or the IME has, a key under a modal dialog, and a key
 * in a key recorder, a menu or an inert part stay there. A terminal keeps
 * each key that `terminalKeyTarget` does not give to the workbench.
 */
export function windowKey(
  event: KeyboardEvent,
  platform: Platform,
  allowRepeat = false,
) {
  if (!commandKey(event, allowRepeat) || hasModal()) return false
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[data-record-key], [role=menu], [inert]')) return false
  return (
    !target?.closest('.xterm') ||
    terminalKeyTarget(event, platform) === 'workbench'
  )
}

/**
 * A layer of the window over the editor area: a modal dialog, a menu, a list,
 * a popover, a tooltip, or the drawer of a narrow window. A child webview
 * stays over each one, so a page of the browser hides
 * (docs/architecture/workbench.md, "Browser panel").
 */
const layer = `${modal}, [role="menu"], [role="listbox"], [data-slot="popover-content"], [data-slot="tooltip-content"], [data-drawer]`

/**
 * The attributes that the selector of the layers reads. A watch of the layers
 * sees each change of them, as the `open` attribute of a `dialog`.
 */
export const layerAttributes = [
  ...new Set(Array.from(layer.matchAll(/\[([\w-]+)/g), ([, name]) => name)),
]

/** Whether a layer of the window is open over the editor area. */
export function hasLayer() {
  return !!document.querySelector(layer)
}
