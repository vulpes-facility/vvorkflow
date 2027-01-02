import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { PageReader, type PageReaderProps } from './page-reader'
import type { OpenPages } from './document-pages'

GlobalWorkerOptions.workerSrc = worker

async function pageText(pdf: PDFDocumentProxy, page: number) {
  const record = await (await pdf.getPage(page)).getTextContent()
  return record.items
    .map((item) => ('str' in item ? item.str + (item.hasEOL ? ' ' : '') : ''))
    .join('')
    .replace(/\s+/g, ' ')
}

const openPdf: OpenPages = async (data, signal) => {
  const task = getDocument({
    data: data.slice(),
    useWasm: false,
    useSystemFonts: true,
    maxImageSize: 16777216,
    useWorkerFetch: false,
  })
  signal.addEventListener('abort', () => void task.destroy(), { once: true })
  const pdf = await task.promise
  return {
    count: pdf.numPages,
    async size(page) {
      return (await pdf.getPage(page)).getViewport({ scale: 1 })
    },
    async draw(page, canvas, stop) {
      const current = await pdf.getPage(page)
      stop.throwIfAborted()
      const unit = current.getViewport({ scale: 1 })
      const viewport = current.getViewport({ scale: canvas.width / unit.width })
      const render = current.render({ canvas, viewport })
      const cancel = () => render.cancel()
      stop.addEventListener('abort', cancel, { once: true })
      try {
        await render.promise
      } finally {
        stop.removeEventListener('abort', cancel)
      }
    },
    text: (page) => pageText(pdf, page),
  }
}

export default function PdfReader(props: PageReaderProps) {
  return <PageReader {...props} open={openPdf} />
}
