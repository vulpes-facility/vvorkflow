import { useState, useEffect, useEffectEvent, useRef } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  Search,
} from 'lucide-react'
import { Button, IconButton, Input } from '@/shared/ui'
import type { ViewerSnapshot } from '../../model/workspace-tabs'
import { useViewer } from './use-viewer'
import { pageKey } from './page-key'
import {
  pageGroup,
  drawPages,
  type DocumentPages,
  type OpenPages,
} from './document-pages'
import { errorText } from '@/shared/lib'

export interface PageReaderProps {
  data: Uint8Array
  initial?: ViewerSnapshot
  panel: DockviewPanelApi
  onPosition?: (snapshot: ViewerSnapshot) => void
}

export function PageReader({
  data,
  initial,
  panel,
  onPosition,
  open,
}: PageReaderProps & { open: OpenPages }) {
  const { position, remember } = useViewer(panel, initial, onPosition)
  const [page, setPage] = useState(initial?.page ?? 1)
  const [zoom, setZoom] = useState(initial?.zoom ?? 100)
  const [book, setBook] = useState<DocumentPages>()
  const [two, setTwo] = useState(initial?.twoPages ?? false)
  const [error, fail] = useState('')
  const [term, setTerm] = useState('')
  const [matches, results] = useState<number[]>()
  const [query, search] = useState('')
  const [text, showText] = useState('')
  const view = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [{ width, height }, measure] = useState({ width: 0, height: 0 })
  const previousButton = useRef<HTMLButtonElement>(null)
  const nextButton = useRef<HTMLButtonElement>(null)
  const submitted = useRef(false)
  const maxHeight = two ? height : Infinity
  const pages = book?.count ?? 0
  const { first, step } = pageGroup(page, pages, two)
  // A last scroll event of the previous canvas can arrive during a turn.
  const landing = useRef<'top' | 'bottom' | undefined>(undefined)
  const move = (n: number, bottom = false) => {
    if (!Number.isInteger(n) || n < 1 || n > pages || n === page) return
    submitted.current = false
    landing.current = bottom ? 'bottom' : 'top'
    remember({ page: n, top: 0, left: 0 })
    setPage(n)
  }
  const turn = (direction: -1 | 1, bottom = false) => {
    const target = first + step * direction
    if (target < 1 || target > pages) return
    // Keep Enter on an enabled button. Move focus before it is disabled.
    if (
      (target === 1 && document.activeElement === previousButton.current) ||
      (target + step > pages && document.activeElement === nextButton.current)
    )
      view.current?.focus({ preventScroll: true })
    move(target, bottom)
  }
  const scale = (n: number) => {
    if (n < 25 || n > 400) return
    remember({ zoom: n })
    setZoom(n)
  }
  const toggle = () => {
    landing.current = 'top'
    remember({ twoPages: !two, top: 0, left: 0 })
    setTwo(!two)
    view.current?.focus({ preventScroll: true })
  }
  // The viewport can move before its scroll event arrives. Use the live
  // offsets until the old canvas goes away, except during a page turn.
  const rememberScroll = () => {
    const port = view.current
    if (
      !landing.current &&
      host.current?.firstChild &&
      port?.clientWidth &&
      port.clientHeight
    )
      remember({ page, top: port.scrollTop, left: port.scrollLeft })
  }
  const replacePages = useEffectEvent((...canvases: HTMLCanvasElement[]) => {
    rememberScroll()
    host.current?.replaceChildren(...canvases)
  })
  // A file watch can replace the snapshot during the first open. Reset only
  // the old results and keep the focused view and its fields mounted.
  const [snapshot, setSnapshot] = useState(data)
  if (snapshot !== data) {
    setSnapshot(data)
    setBook(undefined)
    fail('')
    results(undefined)
    showText('')
  }
  useEffect(() => {
    const load = new AbortController()
    submitted.current = false
    replacePages()
    void open(data, load.signal)
      .then((doc) => {
        if (load.signal.aborted) return
        if (!Number.isSafeInteger(doc.count) || doc.count < 1)
          throw new Error('The document has no pages.')
        setBook(doc)
        setPage((previous) => Math.min(previous, doc.count))
      })
      .catch((reason) => {
        if (!load.signal.aborted) fail(errorText(reason))
      })
    return () => load.abort()
  }, [data, open])
  useEffect(() => {
    const element = view.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        measure({
          width: Math.floor(entry.contentRect.width),
          height: Math.floor(entry.contentRect.height),
        })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const surface = host.current,
      port = view.current
    if (!book || !surface || !port || !width) return
    const controller = new AbortController()
    const { signal } = controller
    const gap = Number.parseFloat(getComputedStyle(surface).columnGap) || 0
    const { visible, step } = pageGroup(page, book.count, two)
    const slot = Math.max(1, (width - (step - 1) * gap) / step)
    void drawPages(book, visible, { width: slot, maxHeight, zoom }, signal)
      .then((canvases) => {
        if (signal.aborted) return
        const active = canvases[visible.indexOf(page)]!
        active.setAttribute('aria-current', 'page')
        if (two) active.classList.add('ring-2', 'ring-ring')
        replacePages(...canvases)
        port.scrollTop =
          landing.current === 'bottom'
            ? port.scrollHeight
            : position.current.top
        port.scrollLeft = landing.current
          ? active.offsetLeft - canvases[0]!.offsetLeft
          : position.current.left
        landing.current = undefined
        if (port.clientWidth && port.clientHeight)
          remember({ page, top: port.scrollTop, left: port.scrollLeft })
        fail('')
      })
      .catch((reason) => {
        if (!signal.aborted) {
          replacePages()
          landing.current = undefined
          fail(errorText(reason))
        }
      })
    return () => controller.abort()
  }, [book, page, two, width, maxHeight, zoom, position, remember])
  useEffect(() => {
    if (!book) return
    const controller = new AbortController()
    const { signal } = controller
    void book
      .text(page, signal)
      .then((value) => {
        if (!signal.aborted) showText(value)
      })
      .catch(() => {
        if (!signal.aborted) showText('')
      })
    return () => controller.abort()
  }, [book, page])
  useEffect(() => {
    if (!book || !query) return
    const scanJob = new AbortController()
    const scan = async () => {
      const hits: number[] = []
      for (let n = 1; n <= book.count; n++) {
        const content = await book.text(n, scanJob.signal)
        if (scanJob.signal.aborted) return
        if (content.toLowerCase().includes(query)) hits.push(n)
      }
      results(hits)
      // A file change refreshes the hits, without repeating a search jump.
      if (!submitted.current) return
      submitted.current = false
      if (hits[0]) {
        if (hits[0] !== position.current.page) landing.current = 'top'
        else view.current?.scrollTo(0, 0)
        remember({ page: hits[0], top: 0, left: 0 })
        setPage(hits[0])
      }
    }
    void scan().catch((reason) => {
      if (!scanJob.signal.aborted) fail(errorText(reason))
    })
    return () => {
      scanJob.abort()
    }
  }, [book, query, remember, position])
  const match = text.toLowerCase().indexOf(query)
  const find = () => {
    if (matches?.length) move(matches.find((n) => n > page) ?? matches[0]!)
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keys bubble from the focusable page view and its buttons.
    <section
      aria-label="Document preview"
      onKeyDown={(event) =>
        pageKey(event, view.current, turn, !!landing.current)
      }
      className="flex h-full min-w-0 flex-col bg-editor text-ui text-foreground"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-hairline px-2 py-1">
        <IconButton
          ref={previousButton}
          label="Previous page"
          icon={ChevronLeft}
          disabled={first <= 1}
          keys="←"
          onClick={() => turn(-1)}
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
          <Input
            key={page}
            name="page"
            className="h-7 w-16 bg-editor px-1"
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
          ref={nextButton}
          label="Next page"
          icon={ChevronRight}
          disabled={first + step > pages}
          keys="→"
          onClick={() => turn(1)}
        />
        <IconButton
          label="Two pages"
          icon={BookOpen}
          pressed={two}
          onClick={toggle}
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
          title={two ? 'Fit pages' : 'Fit width'}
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
              submitted.current = !!next
              search(next)
            }
          }}
        >
          <Input
            type="search"
            className="h-7 w-40 bg-editor px-2"
            aria-label="Find in document"
            placeholder="Find in document"
            value={term}
            onChange={(e) => {
              setTerm(e.target.value)
              submitted.current = false
              search('')
              results(undefined)
            }}
          />
          <IconButton
            label="Find next page"
            icon={Search}
            onClick={(event) => event.currentTarget.form?.requestSubmit()}
            disabled={!book || !term.trim()}
          />
        </form>
      </div>
      {query && (
        <p
          role="status"
          className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-3 py-1 text-xs"
        >
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {matches
              ? matches.length === 1
                ? '1 matching page'
                : matches.length + ' matching pages'
              : 'Searching…'}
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
      {!book && !error && (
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
        onScroll={rememberScroll}
      >
        <div ref={host} className="mx-auto flex w-fit items-start gap-3" />
      </div>
      {text && (
        <details className="max-h-48 overflow-auto border-t border-hairline px-3 py-1">
          <summary className="min-h-6 cursor-pointer text-xs">
            Page text
          </summary>
          <p className="wrap-anywhere whitespace-pre-wrap select-text">
            {text}
          </p>
        </details>
      )}
    </section>
  )
}
