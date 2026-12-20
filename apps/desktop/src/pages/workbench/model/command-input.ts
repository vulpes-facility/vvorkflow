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
 * Whether a modal dialog is open. A popover is a dialog that is not modal: it
 * never blocks the shortcuts of the window or the input of a terminal
 * (docs/conventions/design.md, "Side bar views").
 */
export function hasModal() {
  return !!document.querySelector(
    '[role="dialog"]:not([data-closed], [hidden], [data-slot="popover-content"]), [role="alertdialog"]:not([data-closed], [hidden]), dialog[open]',
  )
}
