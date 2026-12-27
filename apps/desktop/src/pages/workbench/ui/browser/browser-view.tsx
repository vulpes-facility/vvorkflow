import { localKey } from '../../model/command-input'
import type { DockviewPanelApi } from 'dockview-react'
import { ArrowLeft, ArrowRight, Globe, RotateCw } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { serialQueue } from '@/shared/lib'
import { EmptyState, ErrorMark, IconButton, Input } from '@/shared/ui'
import { hostOf, type Bounds, type BrowserSource } from '../../model/browser'
import { watchCover, type Cover } from './window-layers'
import { errorText } from '@/shared/lib'

interface BrowserViewProps {
  /** The id of the tab, which names its page. */
  id: string
  /**
   * The address that the page opens at once, as in a tab that comes back
   * with its workspace. Without it, the tab waits for an address.
   */
  url?: string
  source: BrowserSource
  panel: DockviewPanelApi
  /**
   * The zoom level of the windows. The app core places the page by the zoom
   * of the settings, so a new zoom places the page again.
   */
  windowZoom?: number
}

function boundsOf(element: Element): Bounds {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height }
}

/**
 * A browser tab: the address bar, and the area that the page covers. A tab
 * with an address opens its page when it first shows, as a browser restores
 * its tabs; a new tab waits for an address. The address bar keeps what the
 * user types, as in Chrome and Firefox: an address of the page waits for the
 * end of the edit, which Escape, a focus that leaves the field, or an
 * address that opens makes; a refused address stays with its error until
 * Escape or a change. The page shows only while the
 * tab shows and no layer of the window covers it, because a webview stays
 * over the web UI. The requests of the page go one after another, and the address
 * bar takes no address while one has not ended. The parameters of the panel
 * keep the address of the page.
 */
export function BrowserView({
  id,
  url,
  source,
  panel,
  windowZoom = 0,
}: BrowserViewProps) {
  // The address of the page, and the text that the user types over it.
  const [pageAddress, setPageAddress] = useState(url ?? '')
  const [draft, setDraft] = useState<string>()
  const address = draft ?? pageAddress
  /** Ends the edit of the address bar, unless the user typed more since `text`. */
  const settle = (text: string) =>
    setDraft((current) => (current === text ? undefined : current))
  const [opened, setOpened] = useState(false)
  const [error, setError] = useState<string>()
  // The requests of the page go to the app core one after another, so that
  // the close of the page comes after its open.
  const [requests] = useState(serialQueue)
  const area = useRef<HTMLDivElement>(null)
  const alert = useId()

  // A tab with an address opens its page when it first shows. The close of
  // the tab closes the page after its other requests.
  const first = useRef(url)
  useEffect(() => {
    const start = first.current
    const element = area.current
    let started = false
    const show = () => {
      if (started || !start || !element || !panel.isVisible) return
      started = true
      void requests
        .run(() => source.open(id, start, boundsOf(element)))
        .then(
          () => setOpened(true),
          (thrown: unknown) => setError(errorText(thrown)),
        )
    }
    show()
    const visibility = panel.onDidVisibilityChange(show)
    return () => {
      visibility.dispose()
      void requests.run(() => source.close(id)).catch(() => {})
    }
  }, [id, source, panel, requests])

  // The address bar and the title of the tab follow the page.
  useEffect(
    () =>
      source.subscribe((page, url) => {
        if (page !== id) return
        setPageAddress(url)
        panel.setTitle(hostOf(url))
        panel.updateParameters({ url })
      }),
    [source, id, panel],
  )

  // The page follows its area, the visibility of the tab, and the layers of
  // the window. A hidden tab hides its page once, and reads and watches
  // nothing until it shows again.
  useEffect(() => {
    const element = area.current
    if (!opened || !element) return
    // Only a new place goes to the app core.
    let bounds: Bounds = { x: 0, y: 0, width: 0, height: 0 }
    let last = ''
    let cover: Cover | undefined
    const place = () => {
      const shown = panel.isVisible
      if (shown) bounds = boundsOf(element)
      const visible = shown && bounds.width > 0 && !cover?.covered()
      const key = JSON.stringify([bounds, visible, windowZoom])
      if (key === last) return
      last = key
      void source.place(id, bounds, visible).catch(() => {})
    }
    let unwatch = () => {}
    const follow = () => {
      unwatch()
      unwatch = () => {}
      if (!panel.isVisible) {
        place()
        return
      }
      const size = new ResizeObserver(place)
      size.observe(element)
      const watch = watchCover(element, place)
      cover = watch
      window.addEventListener('resize', place)
      place()
      unwatch = () => {
        size.disconnect()
        watch.stop()
        cover = undefined
        window.removeEventListener('resize', place)
      }
    }
    follow()
    const visibility = panel.onDidVisibilityChange(follow)
    return () => {
      visibility.dispose()
      unwatch()
    }
  }, [opened, id, source, panel, windowZoom])

  function go() {
    const element = area.current
    if (!element || !address.trim() || requests.busy) return
    setError(undefined)
    const text = address
    const request = opened
      ? requests.run(() => source.navigate(id, text)).then(setPageAddress)
      : requests
          .run(() => source.open(id, text, boundsOf(element)))
          .then(() => setOpened(true))
    // An address that opens ends the edit; a refused one stays to be fixed.
    void request.then(
      () => settle(text),
      (thrown: unknown) => setError(errorText(thrown)),
    )
  }

  const step = (name: 'back' | 'forward' | 'reload') =>
    void source.history(id, name).catch(() => {})
  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="flex shrink-0 items-center gap-1 border-b border-hairline px-2 py-1">
        <IconButton
          icon={ArrowLeft}
          label="Back"
          disabled={!opened}
          onClick={() => step('back')}
        />
        <IconButton
          icon={ArrowRight}
          label="Forward"
          disabled={!opened}
          onClick={() => step('forward')}
        />
        <IconButton
          icon={RotateCw}
          label="Reload"
          disabled={!opened}
          onClick={() => step('reload')}
        />
        <Input
          data-tab-focus
          aria-label="Address"
          placeholder="Address, as localhost:5173"
          value={address}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(undefined)
          }}
          onKeyDown={(event) => {
            if (!localKey(event.nativeEvent)) return
            if (event.key === 'Enter') {
              event.preventDefault()
              go()
            } else if (event.key === 'Escape' && draft !== undefined) {
              // Escape gives back the address of the page, and does nothing
              // else.
              event.preventDefault()
              event.stopPropagation()
              setDraft(undefined)
              setError(undefined)
            }
          }}
          onBlur={() => {
            // A refused address stays with its error, which the warning mark
            // tells on hover and on keyboard focus.
            if (!error) setDraft(undefined)
          }}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? alert : undefined}
          className="min-w-0 flex-1"
        />
        {error && (
          <ErrorMark label="Address error" message={error} messageId={alert} />
        )}
      </div>
      {/* The page covers this area; before it opens, the area tells what to do. */}
      <div ref={area} className="relative min-h-0 flex-1">
        {!opened && (
          <EmptyState icon={Globe} title="Type an address, and press Enter." />
        )}
      </div>
    </div>
  )
}
