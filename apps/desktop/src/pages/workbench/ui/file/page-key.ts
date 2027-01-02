import type { KeyboardEvent } from 'react'

/** The viewport scrolls first. A single key can scroll or turn, never both.
 * Mirror the PDF.js exclusions for fields and let workbench shortcuts pass. */
export function pageKey(
  event: KeyboardEvent<HTMLElement>,
  view: HTMLElement | null,
  turn: (direction: -1 | 1, bottom: boolean) => void,
  landing: boolean,
) {
  if (
    !view ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229 ||
    !(event.target instanceof HTMLElement) ||
    event.target.isContentEditable ||
    event.target.closest(
      'input, textarea, select, details, [role="combobox"]',
    ) ||
    !event.currentTarget.contains(event.target)
  )
    return
  const { key } = event
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const step = key === 'PageUp' || key === 'PageDown'
  if (!horizontal && !step && key !== 'ArrowUp' && key !== 'ArrowDown') return
  event.preventDefault()
  const direction =
    key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' ? -1 : 1
  if (horizontal) {
    if (view.scrollWidth > view.clientWidth + 1)
      view.scrollLeft += direction * 40
    else turn(direction, false)
    return
  }
  // The scroll edge still belongs to the previous page while drawing.
  if (landing) return
  const edge =
    direction < 0
      ? view.scrollTop <= 1
      : view.scrollTop + view.clientHeight >= view.scrollHeight - 1
  if (edge) turn(direction, direction < 0)
  else
    view.scrollTop +=
      direction * (step ? Math.max(1, view.clientHeight * 0.875) : 40)
}
