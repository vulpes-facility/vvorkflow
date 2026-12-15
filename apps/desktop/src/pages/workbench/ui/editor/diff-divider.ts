import type { MergeView } from '@codemirror/merge'
import { localKey } from '../../model/command-input'

const minimum = 20
const maximum = 100 - minimum

/** Resize the two flex items without replacing either editor or its scroll area. */
export function addDiffDivider(
  merge: MergeView,
  split: { current: number },
  id: string,
) {
  const left = merge.a.dom.parentElement!
  const right = merge.b.dom.parentElement!
  left.id = id
  const divider = document.createElement('div')
  divider.className = 'diff-divider'
  divider.tabIndex = 0
  divider.setAttribute('role', 'separator')
  divider.setAttribute('aria-orientation', 'vertical')
  divider.setAttribute('aria-label', 'Resize diff panes')
  divider.setAttribute('aria-controls', id)
  divider.setAttribute('aria-valuemin', String(minimum))
  divider.setAttribute('aria-valuemax', String(maximum))
  divider.title =
    'Drag or use the arrow keys to resize. Double-click or press Enter to reset.'
  right.before(divider)

  function resize(value: number) {
    const percent = Math.min(
      maximum,
      Math.max(minimum, Math.round(value * 10) / 10),
    )
    split.current = percent
    left.style.flexGrow = String(percent)
    right.style.flexGrow = String(100 - percent)
    divider.setAttribute('aria-valuenow', String(percent))
    merge.a.requestMeasure()
    merge.b.requestMeasure()
  }
  resize(split.current)

  let drag:
    | { pointerId: number; start: number; initial: number; width: number }
    | undefined
  divider.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return
    const width =
      left.getBoundingClientRect().width + right.getBoundingClientRect().width
    if (!width) return
    event.preventDefault()
    divider.setPointerCapture(event.pointerId)
    drag = {
      pointerId: event.pointerId,
      start: event.clientX,
      initial: split.current,
      width,
    }
    divider.dataset.dragging = ''
  }
  divider.onpointermove = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    resize(drag.initial + ((event.clientX - drag.start) * 100) / drag.width)
  }
  divider.onlostpointercapture = (event) => {
    if (event.pointerId !== drag?.pointerId) return
    drag = undefined
    delete divider.dataset.dragging
  }
  divider.ondblclick = (event) => {
    if (event.button === 0) resize(50)
  }
  divider.onkeydown = (event) => {
    if (drag || !localKey(event)) return
    switch (event.key) {
      case 'ArrowLeft':
        resize(split.current - 5)
        break
      case 'ArrowRight':
        resize(split.current + 5)
        break
      case 'Home':
        resize(minimum)
        break
      case 'End':
        resize(maximum)
        break
      case 'Enter':
        resize(50)
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }
}
