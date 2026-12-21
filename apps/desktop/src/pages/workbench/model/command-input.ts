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
 * A layer of the window: a modal dialog, a menu, a list, a popover, a
 * tooltip, or the drawer of a narrow window. A child webview stays over each
 * one, so a page of the browser hides while a layer covers it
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

/** The layers of the window that are open now. */
export function openLayers(): Element[] {
  return [...document.querySelectorAll(layer)]
}
