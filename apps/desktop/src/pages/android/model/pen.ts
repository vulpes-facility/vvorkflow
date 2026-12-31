/** The displayed text, including a read-only editor or terminal scrollback. */
export interface SelectableText {
  input: HTMLElement
  /** A character or cell offset, in the units of this view. */
  at: (point: { x: number; y: number }) => number | null
  select: (anchor: number, head: number) => void
  selectAll: () => void
  selection: () => string
  reportsMouse?: boolean
}

type Point = { x: number; y: number }
interface Contact extends Point {
  id: number
  text: SelectableText
  anchor: number
  moved: boolean
}

/**
 * Only a pen drag selects here. Let WebView handle taps, handwriting and the
 * native touch menu. Leave the mouse to the view except for a context menu.
 * A terminal in mouse mode still takes its own right click.
 */
export function bindPen(
  host: HTMLElement,
  current: () => SelectableText | undefined,
  menu: (text: SelectableText, point: Point) => void,
  signal: AbortSignal,
) {
  const options = { signal, capture: true }
  let tip: Contact | undefined
  const ignored = new Set<number>()
  const release = () => {
    tip = undefined
  }
  const end = (event: PointerEvent) => {
    if (ignored.delete(event.pointerId)) stop(event)
    if (event.pointerId === tip?.id) release()
  }
  const stop = (event: Event) => {
    if (event.cancelable) event.preventDefault()
    event.stopPropagation()
  }
  const secondary = (event: PointerEvent) => {
    const text = current()
    if (!text || event.pointerType !== 'pen' || !(event.buttons & 2))
      return false
    stop(event)
    release()
    menu(text, event)
    return true
  }
  host.addEventListener(
    'contextmenu',
    (event) => {
      if (event.pointerType === 'touch') return
      const text = current()
      if (
        !text ||
        (text.reportsMouse && !event.shiftKey && event.pointerType !== 'pen')
      )
        return
      stop(event)
      menu(text, event)
    },
    options,
  )
  host.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'pen' || secondary(event) || event.button !== 0)
        return
      const text = current()
      if (!text) return
      const anchor = text.at(event)
      if (anchor == null) return
      tip = {
        id: event.pointerId,
        anchor,
        text,
        x: event.clientX,
        y: event.clientY,
        moved: false,
      }
    },
    options,
  )
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!tip || tip.id !== event.pointerId || secondary(event)) return
      if (
        !tip.moved &&
        Math.hypot(event.clientX - tip.x, event.clientY - tip.y) < 3
      )
        return
      const head = tip.text.at(event)
      if (head == null) return
      stop(event)
      tip.moved = true
      tip.text.select(tip.anchor, head)
    },
    options,
  )
  // A pen can have only pointer events. Then the first touch is a
  // second contact even though touches.length is one. Cancel touchstart
  // too, or WebView can still send a click after the prevented pointerdown.
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (tip && event.pointerType === 'touch') {
        ignored.add(event.pointerId)
        stop(event)
      }
    },
    options,
  )
  window.addEventListener(
    'touchstart',
    (event) => {
      if (ignored.size || (tip && event.touches.length > 1)) stop(event)
    },
    { ...options, passive: false },
  )
  window.addEventListener(
    'touchmove',
    (event) => {
      if (tip || ignored.size) stop(event)
    },
    { ...options, passive: false },
  )
  window.addEventListener('pointerup', end, options)
  window.addEventListener('pointercancel', end, options)
  window.addEventListener(
    'blur',
    () => {
      ignored.clear()
      release()
    },
    { signal },
  )
}
