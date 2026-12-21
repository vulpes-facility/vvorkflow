import { useState, useEffect, useRef } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { ChevronLeft, ChevronRight, Minus, Plus, Search } from 'lucide-react'
import { Button, IconButton } from '@/shared/ui'
import type { ViewerSnapshot } from '../../model/workspace-tabs'
import { useViewer } from './use-viewer'
import { errorText } from '@/shared/lib'

GlobalWorkerOptions.workerSrc = worker

async function pageText(pdf: PDFDocumentProxy, page: number) {
  const record = await (await pdf.getPage(page)).getTextContent()
  return record.items
    .map((item) => ('str' in item ? item.str + (item.hasEOL ? ' ' : '') : ''))
    .join('')
    .replace(/\s+/g, ' ')
}

export default function PdfReader({
  data,
  initial,
  panel,
}: {
  data: Uint8Array
  initial?: ViewerSnapshot
  panel: DockviewPanelApi
}) {
  const { position, remember } = useViewer(panel, initial)
  const [page, setPage] = useState(initial?.page ?? 1)
  const [zoom, setZoom] = useState(initial?.zoom ?? 100)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [error, fail] = useState('')
  const [term, setTerm] = useState('')
  const [matches, results] = useState<number[]>()
  const [query, search] = useState('')
  const [text, showText] = useState('')
  const view = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [width, measure] = useState(0)
  const pages = pdf?.numPages ?? 0
  const move = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > pages || n === page) return
    remember({ page: n, top: 0, left: 0 })
    setPage(n)
  }
  const scale = (n: number) => {
    if (n < 25 || n > 400) return
    remember({ zoom: n })
    setZoom(n)
  }
  useEffect(() => {
    let disposed = false
    const task = getDocument({
      data: data.slice(),
      useWasm: false,
      useSystemFonts: true,
      maxImageSize: 16777216,
      useWorkerFetch: false,
    })
    void task.promise
      .then((doc) => {
        if (disposed) return
        setPdf(doc)
        setPage((previous) => Math.min(previous, doc.numPages))
      })
      .catch((reason) => {
        if (!disposed) fail(errorText(reason))
      })
    return () => {
      disposed = true
      void task.destroy()
    }
  }, [data])
  useEffect(() => {
    const element = view.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        measure(Math.floor(entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const surface = host.current,
      port = view.current
    if (!pdf || !surface || !port || !width) return
    let cancelled = false
    let cancel: (() => void) | undefined
    const draw = async () => {
      const current = await pdf.getPage(page)
      if (cancelled) return
      const unit = current.getViewport({ scale: 1 })
      const viewport = current.getViewport({
        scale: ((width / unit.width) * zoom) / 100,
      })
      const density = Math.min(
        window.devicePixelRatio || 1,
        2,
        8192 / Math.max(viewport.width, viewport.height),
        Math.sqrt(16777216 / (viewport.width * viewport.height)),
      )
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width * density)
      canvas.height = Math.ceil(viewport.height * density)
      canvas.style.width = viewport.width + 'px'
      canvas.style.height = viewport.height + 'px'
      canvas.setAttribute('aria-label', 'Page ' + page)
      const render = current.render({
        canvas,
        viewport,
        transform: [density, 0, 0, density, 0, 0],
      })
      cancel = () => render.cancel()
      await render.promise
      if (cancelled) return
      surface.replaceChildren(canvas)
      port.scrollTop = position.current.top
      port.scrollLeft = position.current.left
      fail('')
    }
    void draw().catch((reason) => {
      if (!cancelled) fail(errorText(reason))
    })
    void pageText(pdf, page)
      .then((value) => {
        if (!cancelled) showText(value)
      })
      .catch(() => {
        if (!cancelled) showText('')
      })
    return () => {
      cancelled = true
      cancel?.()
    }
  }, [pdf, page, width, zoom, position])
  useEffect(() => {
    if (!pdf || !query) return
    let stopped = false
    const scan = async () => {
      const hits: number[] = []
      for (let n = 1; n <= pdf.numPages; n++) {
        const content = await pageText(pdf, n)
        if (stopped) return
        if (content.toLowerCase().includes(query)) hits.push(n)
      }
      results(hits)
      if (hits[0]) {
        remember({ page: hits[0], top: 0, left: 0 })
        setPage(hits[0])
      }
    }
    void scan().catch((reason) => {
      if (!stopped) fail(errorText(reason))
    })
    return () => {
      stopped = true
    }
  }, [pdf, query, remember])
  const match = text.toLowerCase().indexOf(query)
  const find = () => {
    if (matches?.length) move(matches.find((n) => n > page) ?? matches[0]!)
  }
  return (
    <section
      aria-label="Document preview"
      className="flex h-full min-w-0 flex-col bg-editor text-ui text-foreground"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-hairline px-2 py-1">
        <IconButton
          label="Previous page"
          icon={ChevronLeft}
          disabled={page <= 1}
          onClick={() => move(page - 1)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const input = e.currentTarget.elements.namedItem(
              'page',
            ) as HTMLInputElement
            move(input.valueAsNumber)
          }}
        >
          <input
            key={page}
            name="page"
            className="h-7 w-16 rounded border border-input bg-editor px-1"
            type="number"
            min={1}
            max={pages || 1}
            aria-label="Page number"
            defaultValue={page}
            onBlur={(e) => {
              e.currentTarget.value = String(page)
            }}
          />
        </form>
        <span>of {pages}</span>
        <IconButton
          label="Next page"
          icon={ChevronRight}
          disabled={page >= pages}
          onClick={() => move(page + 1)}
        />
        <IconButton
          label="Zoom out"
          icon={Minus}
          disabled={zoom <= 25}
          onClick={() => scale(zoom - 25)}
        />
        <Button
          variant="ghost"
          size="sm"
          title="Fit width"
          onClick={() => scale(100)}
        >
          {zoom}%
        </Button>
        <IconButton
          label="Zoom in"
          icon={Plus}
          disabled={zoom >= 400}
          onClick={() => scale(zoom + 25)}
        />
        <form
          className="ml-auto flex min-w-0 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            const next = term.trim().toLowerCase()
            if (next === query) find()
            else {
              results(undefined)
              search(next)
            }
          }}
        >
          <input
            type="search"
            className="h-7 w-40 min-w-0 rounded border border-input bg-editor px-2"
            aria-label="Find in document"
            placeholder="Find in document"
            value={term}
            onChange={(e) => {
              setTerm(e.target.value)
              search('')
              results(undefined)
            }}
          />
          <IconButton
            label="Find next page"
            icon={Search}
            onClick={(event) => event.currentTarget.form?.requestSubmit()}
            disabled={!pdf || !term.trim()}
          />
        </form>
      </div>
      {query && (
        <p
          role="status"
          className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-3 py-1 text-xs"
        >
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {matches ? matches.length + ' matching pages' : 'Searching…'}
          </span>
          {match >= 0 && (
            <span className="min-w-0 flex-1 basis-40 truncate">
              {text.slice(Math.max(0, match - 30), match)}
              <mark>{text.slice(match, match + query.length)}</mark>
              {text.slice(match + query.length, match + query.length + 35)}
            </span>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="p-3 text-destructive">
          {error}
        </p>
      )}
      {!pdf && !error && (
        <p role="status" className="p-3">
          Opening document…
        </p>
      )}
      <div
        ref={view}
        role="region"
        tabIndex={0}
        data-tab-focus
        aria-label="Page view"
        className="min-h-0 flex-1 overflow-auto bg-muted p-3 focus-visible:outline-ring"
        onScroll={(e) =>
          remember({
            left: e.currentTarget.scrollLeft,
            top: e.currentTarget.scrollTop,
          })
        }
      >
        <div ref={host} className="mx-auto w-fit shadow-sm" />
      </div>
      {text && (
        <details className="max-h-48 overflow-auto border-t border-hairline px-3 py-1">
          <summary className="min-h-6 cursor-pointer text-xs">
            Page text
          </summary>
          <p className="wrap-anywhere select-text">{text}</p>
        </details>
      )}
    </section>
  )
}
