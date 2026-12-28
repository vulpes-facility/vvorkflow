/**
 * The element that had the focus last, which this keeps only weakly: an
 * element that left the page, such as the editor of a closed tab with its
 * whole document, does not stay in memory through it. Each reader checks
 * `isConnected` itself, because an element can leave the page and stay in
 * memory through another reference.
 */
export class LastFocus<T extends object> {
  #element: WeakRef<T> | undefined

  /** Keeps `element` as the element that has the focus now. */
  remember(element: T) {
    this.#element = new WeakRef(element)
  }

  /** Forgets the element, as if none had the focus. */
  forget() {
    this.#element = undefined
  }

  /** Whether an element had the focus, also one that left the page since. */
  get remembers() {
    return this.#element !== undefined
  }

  /**
   * The element, while something else keeps it in memory, such as the page;
   * none after the garbage collector took it.
   */
  recall(): T | undefined {
    return this.#element?.deref()
  }
}

/** A `finalFocus` function of a Base UI popup. */
type FinalFocusFunction<Args extends unknown[]> = (
  ...args: Args
) => boolean | HTMLElement | null | void

// Two different context menus can close in the same frame. The popup
// that received the last press owns focus, even after it unmounts.
const popups = '[data-focus-owner]'

let lastOwner: string | undefined
/** The last element with the focus outside each popup and the menu bar. */
const lastOutside = new LastFocus<HTMLElement>()

if (typeof document !== 'undefined') {
  const record = (event: Event) => {
    if (event.isTrusted && event.target instanceof Element)
      lastOwner = event.target.closest<HTMLElement>(popups)?.dataset.focusOwner
  }
  document.addEventListener('pointerdown', record, true)
  document.addEventListener('keydown', record, true)
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        !target.closest(`${popups}, [role="menubar"]`)
      )
        lastOutside.remember(target)
    },
    true,
  )
}

/**
 * The element that had the focus before the menu bar, a menu or a dialog
 * took it, while it is in the page: where a dialog that a menu item or the
 * command palette opens gives the focus back.
 */
export function focusBeforePopups() {
  const element = lastOutside.recall()
  return element?.isConnected ? element : undefined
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
 * @param owner The unique ID of the popup.
 * @returns A function that leaves focus with the user or the next popup.
 *   A boolean or a ref is unchanged.
 */
export function keepMovedFocus<Args extends unknown[], Other>(
  finalFocus: FinalFocusFunction<Args> | Other,
  owner: string,
): FinalFocusFunction<Args> | Other {
  if (typeof finalFocus !== 'function') return finalFocus
  const target = finalFocus as FinalFocusFunction<Args>
  return (...args: Args) => {
    // A menu and its dialog can unmount in the same frame. Both see the
    // body until Base UI runs their focus jobs. Only the last popup owns it.
    if (lastOwner && lastOwner !== owner) return false
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected &&
      (active.closest(popups)?.hasAttribute('data-open') || lastOwner !== owner)
    )
      return false
    return target(...args)
  }
}
