import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, Search } from 'lucide-react'
import { XlsxSheetViewer, XlsxWorkbook } from '@silurus/ooxml/xlsx'
import { Button, IconButton, Input } from '@/shared/ui'
import { errorText } from '@/shared/lib'
import { imageResources, loadOffice, officeOptions } from './office-options'
import { pageSize } from './document-pages'
import type { PageReaderProps } from './page-reader'
import { tabStop } from '../../model/use-region-shortcuts'
import { useViewer } from './use-viewer'

type View = Omit<XlsxSheetViewer, 'load'>
interface Sheet {
  name: string
  index: number
}
interface Hit {
  sheet: number
  ref: string
}

async function openWorkbook(
  data: Uint8Array,
  legacy: boolean,
  signal: AbortSignal,
) {
  const legacyXls = legacy
    ? (await import('@silurus/ooxml-legacy-office/xls')).legacyXls
    : undefined
  return loadOffice(data, signal, (bytes) =>
    XlsxWorkbook.load(bytes, { ...officeOptions(), legacyXls }),
  )
}

/** The spreadsheet library owns a single scrolling canvas and cell selection.
 * The tab owns the visible sheet, viewport, search and document lifetime. */
export default function SheetReader({
  data,
  panel,
  initial,
  legacy,
}: PageReaderProps & { legacy: boolean }) {
  const { position, remember } = useViewer(panel, initial)
  const host = useRef<HTMLDivElement>(null)
  const active = useRef<View | undefined>(undefined)
  const [sheets, list] = useState<Sheet[]>([])
  const [index, select] = useState((initial?.page ?? 1) - 1)
  const [zoom, scale] = useState(initial?.zoom ?? 100)
  const [error, fail] = useState('')
  const [cell, show] = useState('')
  const [term, search] = useState('')
  const [results, found] = useState<{ hits: Hit[]; cursor: number }>()
  const [pending, busy] = useState(false)
  const serial = useRef(0)
  const [snapshot, setSnapshot] = useState(data)
  if (snapshot !== data) {
    setSnapshot(data)
    list([])
    found(undefined)
    fail('')
    show('')
    busy(false)
  }

  useEffect(() => {
    const port = host.current
    if (!port) return
    let owned: View | undefined
    const controller = new AbortController()
    const { signal } = controller
    const start = position.current
    const canvas = document.createElement('canvas')
    canvas.className = 'block h-full w-full'
    canvas.setAttribute('aria-label', 'Worksheet')
    port.replaceChildren(canvas)
    const failure = (reason: unknown) => {
      if (!signal.aborted) fail(errorText(reason))
    }
    // The viewer sizes its input layer from the canvas, once at creation
    // and again on relayout. It owns its pixel buffer at the system density.
    const fit = () => {
      const width = port.clientWidth,
        height = port.clientHeight
      if (!width || !height) return
      const dpr = window.devicePixelRatio || 1
      const frame = pageSize({ width, height }, width * dpr, 1, 1)
      canvas.style.width = Math.floor(frame.pixelsX / dpr) + 'px'
      canvas.style.height = Math.floor(frame.pixelsY / dpr) + 'px'
      return true
    }
    const observer = new ResizeObserver(() => {
      if (owned && !signal.aborted && fit())
        void owned.relayout().catch(failure)
    })
    const open = async () => {
      const book = await openWorkbook(data, legacy, signal)
      signal.throwIfAborted()
      const visible = book.sheetNames.flatMap((name, i) =>
        book.isHidden(i) ? [] : [{ name, index: i }],
      )
      if (!visible.length)
        throw new Error('This workbook has no visible sheet.')
      const first =
        visible.find((sheet) => sheet.index === start.page - 1) ?? visible[0]!
      let ready = false
      fit()
      const view = XlsxSheetViewer.fromWorkbook(canvas, book, {
        imageResources,
        enableHyperlinks: false,
        comments: false,
        resizable: false,
        hiddenSheetMode: 'skip',
        zoomMin: 0.25,
        zoomMax: 4,
        cellScale: start.zoom / 100,
        onSheetChange(i) {
          if (signal.aborted || !ready) return
          select(i)
          show('')
          remember({ page: i + 1, left: 0, top: 0 })
        },
        onViewportChange(offset) {
          if (!signal.aborted && ready)
            remember({
              left: Math.max(0, offset.x),
              top: Math.max(0, offset.y),
            })
        },
        onScaleChange(value) {
          if (signal.aborted || !ready) return
          const next = Math.round(value * 100)
          scale(next)
          remember({ zoom: next })
        },
        onSelectionContextChange(context) {
          if (signal.aborted) return
          show(
            context?.kind === 'range'
              ? (context.cells[0]?.displayText ?? '')
              : '',
          )
        },
        onError: failure,
      })
      owned = view
      active.current = view
      await view.goToSheet(first.index)
      signal.throwIfAborted()
      if (start.page === first.index + 1)
        await view.setViewportOffset({ x: start.left, y: start.top })
      signal.throwIfAborted()
      // The tab can receive focus before the viewer adds its cell controls.
      // Hand it on once, only if the user has kept it here during the load.
      observer.observe(port)
      if (document.activeElement === port)
        tabStop(port)?.focus({ preventScroll: true })
      ready = true
      list(visible)
      select(first.index)
      scale(Math.round(view.getScale() * 100))
      remember({ page: first.index + 1 })
    }
    void open().catch(failure)
    return () => {
      observer.disconnect()
      owned?.destroy()
      active.current = undefined
      controller.abort()
      canvas.width = 0
    }
  }, [data, legacy, position, remember])
  async function navigate(act: (view: View, ticket: number) => Promise<void>) {
    const view = active.current
    if (!view || pending) return
    const ticket = ++serial.current
    busy(true)
    fail('')
    try {
      await act(view, ticket)
    } catch (reason) {
      if (active.current === view && ticket === serial.current)
        fail(errorText(reason))
    }
    if (active.current === view) busy(false)
  }
  const find = () =>
    navigate(async (view, ticket) => {
      if (!term.trim()) return
      // The library's search can include hidden sheets even in skip mode.
      const allowed = new Set(sheets.map((sheet) => sheet.index))
      const hits =
        results?.hits ??
        (await view.findText(term.trim())).flatMap(({ location }) =>
          allowed.has(location.sheet)
            ? [{ sheet: location.sheet, ref: location.ref }]
            : [],
        )
      if (active.current !== view || ticket !== serial.current) return
      const cursor = results?.hits.length
        ? (results.cursor + 1) % hits.length
        : 0
      found({ hits, cursor })
      const hit = hits[cursor]
      if (!hit) return
      if (view.sheetIndex !== hit.sheet) await view.goToSheet(hit.sheet)
      if (active.current !== view || ticket !== serial.current) return
      view.setSelection(hit.ref)
      await view.scrollToCell(hit.ref)
    })
  const disabled = !sheets.length || pending
  return (
    <section
      aria-label="Spreadsheet preview"
      className="flex h-full min-w-0 flex-col bg-editor text-ui text-foreground"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-hairline px-2 py-1">
        <select
          aria-label="Sheet"
          className="h-7 max-w-48 rounded-sm border border-input bg-editor px-1"
          disabled={disabled}
          value={index}
          onChange={(event) => {
            const next = Number(event.currentTarget.value)
            void navigate((view) => view.goToSheet(next))
          }}
        >
          {sheets.map((sheet) => (
            <option key={sheet.index} value={sheet.index}>
              {sheet.name}
            </option>
          ))}
        </select>
        <IconButton
          label="Zoom out"
          icon={Minus}
          disabled={disabled || zoom <= 25}
          onClick={() =>
            active.current?.setScale(Math.max(0.25, zoom / 100 - 0.25))
          }
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => active.current?.setScale(1)}
        >
          {zoom}%
        </Button>
        <IconButton
          label="Zoom in"
          icon={Plus}
          disabled={disabled || zoom >= 400}
          onClick={() =>
            active.current?.setScale(Math.min(4, zoom / 100 + 0.25))
          }
        />
        <form
          className="ml-auto flex min-w-0 items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault()
            void find()
          }}
        >
          <Input
            aria-label="Find in workbook"
            className="h-7 w-40 bg-editor px-2"
            placeholder="Find in workbook"
            type="search"
            value={term}
            onChange={(event) => {
              serial.current++
              search(event.target.value)
              found(undefined)
              active.current?.clearFind()
            }}
          />
          <IconButton
            label="Find next cell"
            icon={Search}
            disabled={disabled || !term.trim()}
            onClick={(event) => event.currentTarget.form?.requestSubmit()}
          />
        </form>
      </div>
      {error && (
        <p role="alert" className="p-3 text-destructive">
          {error}
        </p>
      )}
      {!sheets.length && !error && (
        <p role="status" className="p-3">
          Opening spreadsheet…
        </p>
      )}
      {results && (
        <p role="status" className="px-3 py-1 text-xs">
          {results.hits.length
            ? `${results.cursor + 1} of ${results.hits.length} · ${results.hits[results.cursor]!.ref}`
            : 'No matching cells'}
        </p>
      )}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Forward tab activation to the viewer's own keyboard control. */}
      <div
        role="region"
        aria-label="Sheet view"
        tabIndex={-1}
        data-tab-focus
        onFocus={(event) => {
          if (event.target === event.currentTarget)
            tabStop(event.currentTarget)?.focus({ preventScroll: true })
        }}
        className="min-h-0 min-w-0 flex-1 overflow-hidden focus-visible:outline-ring"
        ref={host}
      />
      {cell && (
        <p className="truncate border-t border-hairline px-3 py-1 select-text">
          {cell}
        </p>
      )}
    </section>
  )
}
