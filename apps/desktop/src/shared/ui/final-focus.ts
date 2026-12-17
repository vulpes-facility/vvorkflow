/** A `finalFocus` function of a Base UI popup. */
type FinalFocusFunction<Args extends unknown[]> = (
  ...args: Args
) => boolean | HTMLElement | null | void

/** The popups of the UI kit that take the focus. */
const popups =
  '[data-slot="context-menu-content"], [data-slot="menubar-content"], [data-slot="dialog-content"]'

/** The popup that received the last press, even after its children unmount. */
let lastSlot: string | undefined

if (typeof document !== 'undefined') {
  const record = (event: Event) => {
    if (event.isTrusted && event.target instanceof Element)
      lastSlot = event.target.closest<HTMLElement>(popups)?.dataset.slot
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
 * @returns A function that leaves focus with the user or the next popup.
 *   A boolean or a ref is unchanged.
 */
export function keepMovedFocus<Args extends unknown[], Other>(
  finalFocus: FinalFocusFunction<Args> | Other,
  slot: string,
): FinalFocusFunction<Args> | Other {
  if (typeof finalFocus !== 'function') return finalFocus
  const target = finalFocus as FinalFocusFunction<Args>
  return (...args: Args) => {
    // A menu and its dialog can unmount in the same frame. Both see the
    // body until Base UI runs their focus jobs. Only the last popup owns it.
    if (lastSlot && lastSlot !== slot) return false
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected &&
      (active.closest(popups)?.hasAttribute('data-open') || lastSlot !== slot)
    )
      return false
    return target(...args)
  }
}
