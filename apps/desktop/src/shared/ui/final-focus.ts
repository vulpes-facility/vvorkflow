/** A `finalFocus` function of a Base UI popup. */
type FinalFocusFunction<Args extends unknown[]> = (
  ...args: Args
) => boolean | HTMLElement | null | void

/** The popups of the UI kit that take the focus. */
const popups =
  '[data-slot="context-menu-content"], [data-slot="menubar-content"], [data-slot="dialog-content"]'

/** The target of the last pointer press or key press of the user. */
let lastInput: EventTarget | null = null

if (typeof document !== 'undefined') {
  const record = (event: Event) => {
    if (event.isTrusted) lastInput = event.target
  }
  document.addEventListener('pointerdown', record, true)
  document.addEventListener('keydown', record, true)
}

/**
 * Keeps the focus where the user put it while a popup closed.
 *
 * Base UI asks a `finalFocus` function for its element when the popup
 * unmounts, after its exit animation, and focuses that element with no check
 * for a focus that moved, because it takes a function as an explicit choice.
 * This function adds that check, so that a click in the editor during the
 * animation keeps its focus.
 *
 * The focus stays where it is after a press of the user outside the popup,
 * and in a popup that is open, such as the dialog of a menu item. The press
 * that closes a popup, such as Escape, Enter, or a click on an item, is
 * inside it. A focus that the app moves while the popup closes, such as to a
 * row in the place of a removed row, does not stop the focus of `finalFocus`.
 *
 * @param slot The `data-slot` of the popup.
 * @returns For a function, a function that gives `false`, so that Base UI
 *   moves no focus, while the focus is on an element other than the body,
 *   and that element is in an open popup of the UI kit, or the last press
 *   of the user was outside each popup of `slot`. Otherwise it gives what
 *   `finalFocus` gives. A boolean or a ref is unchanged.
 */
export function keepMovedFocus<Args extends unknown[], Other>(
  finalFocus: FinalFocusFunction<Args> | Other,
  slot: string,
): FinalFocusFunction<Args> | Other {
  if (typeof finalFocus !== 'function') return finalFocus
  const target = finalFocus as FinalFocusFunction<Args>
  return (...args: Args) => {
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected &&
      (active.closest(popups)?.hasAttribute('data-open') ||
        (lastInput instanceof Element &&
          !lastInput.closest(`[data-slot="${slot}"]`)))
    )
      return false
    return target(...args)
  }
}
