/** One renderer per open document. Page numbers start at one. The reader
 * owns the canvases, layout, search, keyboard and stored position. */
export interface DocumentPages {
  count: number
  size: (page: number) => Promise<{ width: number; height: number }>
  draw: (
    page: number,
    canvas: HTMLCanvasElement,
    signal: AbortSignal,
  ) => Promise<void>
  text: (page: number, signal: AbortSignal) => Promise<string>
}

export type OpenPages = (
  data: Uint8Array,
  signal: AbortSignal,
) => Promise<DocumentPages>

export function pageGroup(page: number, count: number, two: boolean) {
  const step = two ? 2 : 1
  const first = page - ((page - 1) % step)
  const visible = two && first < count ? [first, first + 1] : [first]
  return { first, step, visible }
}

/** Share the single-page pixel budget. Keep the CSS width at every zoom. */
export function pageSize(
  unit: { width: number; height: number },
  width: number,
  density: number,
  count: number,
) {
  const height = width * (unit.height / unit.width)
  if (
    !Number.isFinite(height) ||
    height <= 0 ||
    !(width > 0) ||
    unit.width <= 0
  )
    throw new Error('This page has no usable dimensions.')
  const scale = Math.min(
    density || 1,
    2,
    8192 / Math.max(width, height),
    Math.sqrt(16777216 / (count * width * height)),
  )
  return {
    width,
    height,
    pixelsX: Math.max(1, Math.floor(width * scale)),
    pixelsY: Math.max(1, Math.floor(height * scale)),
  }
}

/** Draw in order so that a large second page cannot start a second
 * decode while the first is still pending. Commit the pair together. */
export async function drawPages(
  book: DocumentPages,
  visible: number[],
  slot: { width: number; maxHeight: number; zoom: number },
  signal: AbortSignal,
) {
  // Fit both pages completely at 100%, including the taller one of a pair.
  const sizes = await Promise.all(visible.map((page) => book.size(page)))
  signal.throwIfAborted()
  const fit = Math.min(
    slot.width,
    ...sizes.map((size) => slot.maxHeight * (size.width / size.height)),
  )
  const width = (fit * slot.zoom) / 100
  const canvases: HTMLCanvasElement[] = []
  for (const [index, page] of visible.entries()) {
    const unit = sizes[index]!
    const frame = pageSize(unit, width, window.devicePixelRatio, visible.length)
    const canvas = document.createElement('canvas')
    canvas.width = frame.pixelsX
    canvas.height = frame.pixelsY
    canvas.className = 'shrink-0 shadow-sm'
    canvas.setAttribute('aria-label', 'Page ' + page)
    await book.draw(page, canvas, signal)
    signal.throwIfAborted()
    // Some renderers write device pixels into the CSS size. Restore the
    // logical size after drawing so fit and panning work at any pixel ratio.
    canvas.style.width = frame.width + 'px'
    canvas.style.height = frame.height + 'px'
    canvases.push(canvas)
  }
  return canvases
}
