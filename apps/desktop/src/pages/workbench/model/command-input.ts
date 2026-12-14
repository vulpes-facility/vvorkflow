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

export function hasModal() {
  return !!document.querySelector(
    '[role="dialog"]:not([data-closed], [hidden]), [role="alertdialog"]:not([data-closed], [hidden]), dialog[open]',
  )
}
