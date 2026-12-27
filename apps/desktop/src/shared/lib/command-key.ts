/**
 * Whether a key belongs to the IME: a key of a composition, or the key that
 * the IME takes first, which WebKit and WebView2 give with the key code 229
 * before `isComposing` is true.
 */
export function imeKey(
  event: Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode'>>,
) {
  return event.isComposing === true || event.keyCode === 229
}

/** Ignore input already handled by a control, or still owned by the IME. */
export function commandKey(event: KeyboardEvent, allowRepeat = false) {
  return (
    !event.defaultPrevented && !imeKey(event) && (allowRepeat || !event.repeat)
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
