import { lazy, Suspense } from 'react'
import { PageReader, type PageReaderProps } from './page-reader'
import type { OpenPages } from './document-pages'
import { imageResources, loadOffice, officeOptions } from './office-options'

const SheetReader = lazy(() => import('./sheet-reader'))

function present(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  signal: AbortSignal,
) {
  try {
    signal.throwIfAborted()
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Cannot draw this page.')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
}

/** Keep the layout ratio bounded even for a document with invalid dimensions. */
function size(width: number, height: number) {
  if (!(
    width > 0 &&
    height > 0 &&
    height / width >= 1 / 64 &&
    height / width <= 64
  ))
    throw new Error('Unsupported page dimensions.')
  return { width, height }
}

const slides =
  (legacy: boolean): OpenPages =>
  async (data, signal) => {
    const { PptxPresentation } = await import('@silurus/ooxml/pptx')
    const legacyPpt = legacy
      ? (await import('@silurus/ooxml-legacy-office/ppt')).legacyPpt
      : undefined
    const deck = await loadOffice(data, signal, (bytes) =>
      PptxPresentation.load(bytes, { ...officeOptions(), legacyPpt }),
    )
    const unit = size(deck.slideWidth, deck.slideHeight)
    return {
      count: deck.slideCount,
      size: async () => unit,
      async draw(page, canvas, stop) {
        stop.throwIfAborted()
        const options = {
          width: canvas.width,
          dpr: 1,
          imageResources,
          skipMediaControls: true,
        }
        if (deck.mode === 'worker')
          present(
            canvas,
            await deck.renderSlideToBitmap(page - 1, options),
            stop,
          )
        else await deck.renderSlide(canvas, page - 1, options)
      },
      async text(page, stop) {
        stop.throwIfAborted()
        if (deck.mode === 'worker')
          return (await deck.collectSlideRuns(page - 1))
            .map((run) => run.text)
            .join(' ')
            .replace(/\s+/g, ' ')
        // collectSlideRuns needs OffscreenCanvas. Read the text from a bounded
        // scratch render in WebKit, with no image retained for search.
        const scratch = document.createElement('canvas')
        const runs: string[] = []
        try {
          await deck.renderSlide(scratch, page - 1, {
            width: Math.min(512, Math.floor((1024 * unit.width) / unit.height)),
            dpr: 1,
            imageResources,
            skipMediaControls: true,
            onTextRun: (run) => runs.push(run.text),
          })
          return runs.join(' ').replace(/\s+/g, ' ')
        } finally {
          scratch.width = 0
        }
      },
    }
  }

const pages =
  (legacy: boolean): OpenPages =>
  async (data, signal) => {
    const { DocxDocument } = await import('@silurus/ooxml/docx')
    const legacyDoc = legacy
      ? (await import('@silurus/ooxml-legacy-office/doc')).legacyDoc
      : undefined
    const doc = await loadOffice(data, signal, (bytes) =>
      DocxDocument.load(bytes, { ...officeOptions(), legacyDoc }),
    )
    return {
      count: doc.pageCount,
      async size(page) {
        const { widthPt, heightPt } = doc.pageSize(page - 1)
        return size(widthPt, heightPt)
      },
      async draw(page, canvas, stop) {
        stop.throwIfAborted()
        const options = { width: canvas.width, dpr: 1, imageResources }
        if (doc.mode === 'worker')
          present(canvas, await doc.renderPageToBitmap(page - 1, options), stop)
        else await doc.renderPage(canvas, page - 1, options)
      },
      async text(page, stop) {
        stop.throwIfAborted()
        return (await doc.collectPageRuns(page - 1))
          .map((run) => run.text)
          .join(' ')
          .replace(/\s+/g, ' ')
      },
    }
  }

const ppt = slides(true),
  pptx = slides(false),
  doc = pages(true),
  docx = pages(false)
export default function OfficeReader({
  path,
  ...props
}: PageReaderProps & { path: string }) {
  if (/\.xlsx?$/i.test(path))
    return (
      <Suspense
        fallback={
          <p data-await-editor role="status" className="p-3">
            Opening spreadsheet…
          </p>
        }
      >
        <SheetReader {...props} legacy={/\.xls$/i.test(path)} />
      </Suspense>
    )
  const open = /\.pptx$/i.test(path)
    ? pptx
    : /\.ppt$/i.test(path)
      ? ppt
      : /\.docx$/i.test(path)
        ? docx
        : doc
  return <PageReader {...props} open={open} />
}
