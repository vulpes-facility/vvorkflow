import { localKey } from '../../model/command-input'
import type { DockviewPanelApi } from 'dockview-react'
import { ArrowLeft, ArrowRight, Globe, RotateCw } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { EmptyState, ErrorMark, IconButton, Input } from '@/shared/ui'
import { hostOf, type Bounds, type BrowserSource } from '../../model/browser'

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
}

/**
 * Whether a dialog, a menu, a popover or a tooltip of the window is open,
 * which a page would cover.
 */
const covered = () =>
  document.querySelector(
    '[role="dialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"], [data-slot="tooltip-content"]',
  ) !== null

/**
 * A browser tab: the address bar, and the area that the page covers. The
 * page opens at the first address; it shows only while the tab shows and
 * no dialog, menu, popover or tooltip is open, because a webview stays over
 * the web UI. The parameters of the panel keep the address of the page.
 */
export function BrowserView({ id, url, source, panel }: BrowserViewProps) {
  const [address, setAddress] = useState(url ?? '')
  const [opened, setOpened] = useState(false)
  const [error, setError] = useState<string>()
  const area = useRef<HTMLDivElement>(null)
  const alert = useId()

  // A new tab waits for an address; a tab with an address opens it.
  const first = useRef(url)
  useEffect(() => {
    const element = area.current
    const start = first.current
    if (!start || !element) return
    const { x, y, width, height } = element.getBoundingClientRect()
    source.open(id, start, { x, y, width, height }).then(
      () => setOpened(true),
      (thrown: unknown) =>
        setError(thrown instanceof Error ? thrown.message : String(thrown)),
    )
  }, [id, source])

  // The address bar and the title of the tab follow the page.
  useEffect(
    () =>
      source.subscribe((page, url) => {
        if (page !== id) return
        setAddress(url)
        panel.setTitle(hostOf(url))
        panel.updateParameters({ url })
      }),
    [source, id, panel],
  )

  // The page follows its area, the visibility of the tab, and the layers of
  // the window.
  useEffect(() => {
    const element = area.current
    if (!opened || !element) return
    // Each change of the page of the window calls this: only a new place
    // goes to the app core.
    let last = ''
    const place = () => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const bounds: Bounds = { x, y, width, height }
      const visible = panel.isVisible && width > 0 && !covered()
      const key = JSON.stringify([bounds, visible])
      if (key === last) return
      last = key
      void source.place(id, bounds, visible).catch(() => {})
    }
    place()
    const size = new ResizeObserver(place)
    size.observe(element)
    const layers = new MutationObserver(place)
    layers.observe(document.body, { childList: true, subtree: true })
    const visibility = panel.onDidVisibilityChange(place)
    window.addEventListener('resize', place)
    return () => {
      size.disconnect()
      layers.disconnect()
      visibility.dispose()
      window.removeEventListener('resize', place)
    }
  }, [opened, id, source, panel])

  // The close of the tab closes its page.
  useEffect(() => () => void source.close(id).catch(() => {}), [source, id])

  async function go() {
    const element = area.current
    if (!element || !address.trim()) return
    setError(undefined)
    try {
      if (opened) {
        setAddress(await source.navigate(id, address))
      } else {
        const { x, y, width, height } = element.getBoundingClientRect()
        await source.open(id, address, { x, y, width, height })
        setOpened(true)
      }
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    }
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
            setAddress(event.target.value)
            setError(undefined)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !localKey(event.nativeEvent)) return
            event.preventDefault()
            void go()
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
