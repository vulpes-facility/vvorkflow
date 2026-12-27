import { commandKey } from '../../model/command-input'
import { FileAudio, Maximize2, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ErrorMark, IconButton } from '@/shared/ui'
import {
  fitScale,
  imageWheelZoom,
  stepScale,
  wheelScale,
  zoomKeyAction,
  type Zoom,
} from '../../model/image-zoom'
import type { WheelZoom } from '../../model/zoom'

/** The props of the media viewer. */
export interface MediaViewerProps {
  kind: 'image' | 'video' | 'audio'
  /** The URL of the media. */
  src: string
  /** The name of the file, for the accessible name. */
  name: string
  /**
   * False for a hidden tab: playback stops, and the element drops its decoded
   * data. True again continues at the same position, paused.
   */
  active: boolean
  /** On macOS, take Option with the wheel and WebKit pinch gestures. */
  mac?: boolean
}

/**
 * The viewer of an image, a video, or an audio file, as a tab of the editor
 * area.
 *
 * - Image: fits the view. Actual size, zoom in, zoom out, and reset are
 *   buttons, and the keys `+`, `-`, and `0` while the viewer has the focus.
 *   The wheel with Ctrl, or with Option on macOS, and a touchpad pinch zoom
 *   around the pointer.
 *   The pixel size shows next to the buttons. A transparent image shows on a
 *   checkerboard.
 * - Video and audio: the native element with its controls. It does not play
 *   by itself, and it loads only the metadata.
 * - `active` false: the element stops, remembers its position, and gives up
 *   its source. `active` true: it takes the source and the position back,
 *   paused.
 * - A file that does not decode shows a warning icon with the message in its
 *   tooltip, and no broken image.
 */
export function MediaViewer({
  kind,
  src,
  name,
  active,
  mac = false,
}: MediaViewerProps) {
  // The kind and the source that failed to decode. A new kind or a new source
  // starts clean: the same file can decode as another kind.
  const identity = `${kind}:${src}`
  const [failedIdentity, setFailedIdentity] = useState<string>()
  const failed = failedIdentity === identity
  const viewerId = useId()
  const root = useRef<HTMLDivElement>(null)

  // A new kind, a new source, or a decode error replaces the content of the
  // viewer, and the control that had the focus goes away with it. The label of
  // that control is kept ('' for a control without a label, such as the scroll
  // area), so that the new content can give the focus back (WCAG 2.2 SC
  // 2.4.3). A viewer that did not have the focus does not take it.
  // Each kept label is a new object, so that the same label gives the focus
  // back again.
  const [seen, setSeen] = useState(identity)
  const [refocus, setRefocus] = useState<{ label: string }>()
  const keepFocus = () => {
    const active = document.activeElement
    setRefocus(
      active?.closest(`[data-viewer="${viewerId}"]`)
        ? { label: active.getAttribute('aria-label') ?? '' }
        : undefined,
    )
  }
  if (seen !== identity) {
    setSeen(identity)
    keepFocus()
  }
  const fail = () => {
    keepFocus()
    setFailedIdentity(identity)
  }

  useLayoutEffect(() => {
    if (!refocus) return
    const container = root.current
    if (!container) return
    // The same control, when the new content has it; else the focus target of
    // the content: the scroll area, the media element, or the error icon.
    const same = [...container.querySelectorAll('button')].find(
      (button) =>
        refocus.label !== '' &&
        button.getAttribute('aria-label') === refocus.label,
    )
    ;(
      same ?? container.querySelector<HTMLElement>('[data-viewer-focus]')
    )?.focus()
  }, [refocus])

  let content: React.ReactNode
  if (failed) {
    content = (
      <div className="flex h-full items-center justify-center gap-2 bg-editor px-4">
        <ErrorMark
          data-viewer-focus
          label="File error"
          message={`${name} cannot be decoded.`}
          side="bottom"
        />
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {name}
        </span>
      </div>
    )
  } else if (kind === 'image') {
    content = (
      <ImageViewer
        key={identity}
        src={src}
        name={name}
        active={active}
        mac={mac}
        onError={fail}
      />
    )
  } else {
    content = (
      <PlayerViewer
        key={identity}
        kind={kind}
        src={src}
        name={name}
        active={active}
        onError={fail}
      />
    )
  }
  return (
    <div ref={root} data-viewer={viewerId} className="h-full min-h-0">
      {content}
    </div>
  )
}

interface ImageAnchor {
  x: number
  y: number
  at: { x: number; y: number }
}

function ImageViewer({
  src,
  name,
  active,
  mac,
  onError,
}: {
  src: string
  name: string
  active: boolean
  mac: boolean
  onError: () => void
}) {
  const [zoom, setZoom] = useState<Zoom>({ kind: 'fit' })
  const [natural, setNatural] = useState<{ width: number; height: number }>()
  // The room of the image in the area: its size without the padding.
  const [view, setView] = useState({ width: 0, height: 0 })
  const area = useRef<HTMLDivElement>(null)
  // The point of the image under a point of the window, such as the middle
  // of the view or the pointer, to keep it there.
  const anchor = useRef<ImageAnchor>(undefined)
  const image = useRef<HTMLImageElement>(null)

  // The view has its size before the first paint, so that an image that
  // loads before the first call of the observer fits the view and not a
  // view of no size.
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const measure = () => {
      // The padding of the content is a class, so measure it.
      const style = getComputedStyle(element.firstElementChild ?? element)
      const sum = (a: string, b: string) =>
        (Number.parseFloat(a) || 0) + (Number.parseFloat(b) || 0)
      setView({
        width: element.clientWidth - sum(style.paddingLeft, style.paddingRight),
        height:
          element.clientHeight - sum(style.paddingTop, style.paddingBottom),
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const scale =
    zoom.kind === 'scale' ? zoom.scale : natural ? fitScale(natural, view) : 1

  /** The middle of the view, in the coordinates of the window. */
  function viewCenter() {
    const element = area.current
    if (!element) return undefined
    const box = element.getBoundingClientRect()
    return {
      x: box.left + element.clientLeft + element.clientWidth / 2,
      y: box.top + element.clientTop + element.clientHeight / 2,
    }
  }

  // The scale of the last zoom, for wheel or pinch events before the
  // next render.
  const zoomed = useRef(scale)
  useLayoutEffect(() => {
    zoomed.current = scale
  }, [scale])

  function anchorAt(at = viewCenter()): ImageAnchor | undefined {
    // The point of the image under `at`, as fractions of the image itself:
    // the padding and the margins are not part of it.
    const bounds = image.current?.getBoundingClientRect()
    if (bounds && at && bounds.width > 0 && bounds.height > 0)
      return {
        x: clamp((at.x - bounds.left) / bounds.width),
        y: clamp((at.y - bounds.top) / bounds.height),
        at,
      }
  }

  function zoomTo(next: Zoom, point = anchorAt()) {
    anchor.current = point
    if (next.kind === 'scale') zoomed.current = next.scale
    setZoom(next)
  }

  // After a zoom, the same point of the image is under the same point of the
  // window.
  useLayoutEffect(() => {
    const element = area.current
    const bounds = image.current?.getBoundingClientRect()
    const point = anchor.current
    anchor.current = undefined
    if (!element || !bounds || !point) return
    element.scrollLeft += bounds.left + point.x * bounds.width - point.at.x
    element.scrollTop += bounds.top + point.y * bounds.height - point.at.y
  }, [scale])

  const zoomAt = useEffectEvent(
    (event: MouseEvent, zoom: WheelZoom, previous?: ImageAnchor) => {
      const at = { x: event.clientX, y: event.clientY }
      // WebKit rounds the scroll position. Measuring the same point again
      // for each small change would add the rounding errors of the pinch.
      const point =
        previous && previous.at.x === at.x && previous.at.y === at.y
          ? previous
          : anchorAt(at)
      zoomTo({ kind: 'scale', scale: wheelScale(zoomed.current, zoom) }, point)
      return point
    },
  )

  // Only the scroll area takes zoom events. React's wheel listener is passive.
  useEffect(() => {
    const element = area.current
    if (!element || !active || !natural) return
    let pinch: { scale: number; point?: ImageAnchor } | undefined
    const wheel = (event: WheelEvent) => {
      const zoom = imageWheelZoom(event, mac)
      if (!zoom) return
      event.preventDefault()
      if (event.ctrlKey && pinch) return
      zoomAt(event, zoom)
    }
    // WKWebView gives the scale since the start of the gesture. Cancel it
    // here so WebKit does not also send a Ctrl-wheel for the same change.
    const gesture = (event: Event) => {
      event.preventDefault()
      if (event.type !== 'gesturechange') {
        pinch = event.type === 'gesturestart' ? { scale: 1 } : undefined
        return
      }
      const change = event as MouseEvent & { scale: number }
      const { scale } = change
      if (
        !pinch ||
        !Number.isFinite(scale) ||
        scale <= 0 ||
        scale === pinch.scale
      )
        return
      pinch.point = zoomAt(change, { scale: scale / pinch.scale }, pinch.point)
      pinch.scale = scale
    }
    const controller = new AbortController()
    const options = { passive: false, signal: controller.signal }
    element.addEventListener('wheel', wheel, options)
    if (mac) {
      element.addEventListener('gesturestart', gesture, options)
      element.addEventListener('gesturechange', gesture, options)
      element.addEventListener('gestureend', gesture, options)
      // WebKit can omit gestureend when the user switches apps mid-pinch.
      window.addEventListener(
        'blur',
        () => {
          pinch = undefined
        },
        { passive: true, signal: controller.signal },
      )
    }
    return () => controller.abort()
  }, [active, mac, natural])

  const actual = zoom.kind === 'scale' && zoom.scale === 1
  const act = (action: 'in' | 'out' | 'reset' | 'actual') => {
    if (action === 'reset') zoomTo({ kind: 'fit' })
    else if (action === 'actual')
      zoomTo(actual ? { kind: 'fit' } : { kind: 'scale', scale: 1 })
    else zoomTo({ kind: 'scale', scale: stepScale(scale, action) })
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (!commandKey(event.nativeEvent)) return
    const action = zoomKeyAction(event)
    if (!action) return
    event.preventDefault()
    act(action)
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The keys of the viewer and of its buttons bubble here.
    <div
      onKeyDown={onKeyDown}
      className="flex h-full min-h-0 flex-col bg-editor"
    >
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-hairline px-2">
        <IconButton
          icon={Maximize2}
          label="Actual size"
          pressed={actual}
          onClick={() => act('actual')}
        />
        <IconButton
          icon={ZoomOut}
          label="Zoom out"
          keys="-"
          onClick={() => act('out')}
        />
        <IconButton
          icon={ZoomIn}
          label="Zoom in"
          keys="+"
          onClick={() => act('in')}
        />
        <IconButton
          icon={Scan}
          label="Fit to view"
          keys="0"
          onClick={() => act('reset')}
        />
        {natural && (
          <p className="ml-auto flex min-w-0 items-center gap-2 pl-2 font-mono text-xs text-muted-foreground tabular-nums">
            <span className="truncate">
              {natural.width} × {natural.height}
            </span>
            <span>{Math.round(scale * 100)}%</span>
          </p>
        )}
      </div>
      {/* The scroll area takes the focus, so that the arrow keys scroll a large image. */}
      <div
        ref={area}
        role="group"
        aria-label={name}
        tabIndex={0}
        data-viewer-focus
        className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div className="flex min-h-full w-fit min-w-full p-4">
          <img
            ref={image}
            // An inactive tab gives up the source and its decoded data.
            src={active ? src : undefined}
            alt={name}
            decoding="async"
            draggable={false}
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
            onError={() => active && onError()}
            style={
              natural
                ? {
                    width: Math.max(1, Math.floor(natural.width * scale)),
                    height: Math.max(1, Math.floor(natural.height * scale)),
                    imageRendering: scale >= 2 ? 'pixelated' : undefined,
                  }
                : undefined
            }
            className={`m-auto max-w-none checkerboard ${natural ? '' : 'invisible'}`}
          />
        </div>
      </div>
    </div>
  )
}

function PlayerViewer({
  kind,
  src,
  name,
  active,
  onError,
}: {
  kind: 'video' | 'audio'
  src: string
  name: string
  active: boolean
  onError: () => void
}) {
  const element = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  // The position of the source that the element had when it went inactive.
  const position = useRef<{ src: string; time: number }>(undefined)

  useEffect(() => {
    const media = element.current
    if (!media || !active) return
    const saved = position.current
    // The position comes back when the metadata is there. Until then, the
    // saved position stays, also when the tab goes inactive again.
    let pending = saved?.src === src && saved.time > 0
    const restore = () => {
      pending = false
      if (saved) media.currentTime = saved.time
    }
    if (pending) media.addEventListener('loadedmetadata', restore)
    // Only an active element reports an error: removing the source is not one.
    media.addEventListener('error', onError)
    media.src = src
    return () => {
      media.removeEventListener('loadedmetadata', restore)
      media.removeEventListener('error', onError)
      if (!pending) position.current = { src, time: media.currentTime }
      media.pause()
      // Without a source and a load, the element keeps its decoder.
      media.removeAttribute('src')
      media.load()
    }
  }, [active, src, onError])

  const common = {
    ref: element,
    controls: true,
    tabIndex: 0,
    'data-viewer-focus': true,
    preload: 'metadata',
    'aria-label': name,
  } as const

  if (kind === 'video')
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-editor p-4">
        {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- A file of the user has no captions to show. */}
        <video
          {...common}
          playsInline
          className="max-h-full max-w-full rounded-md bg-muted outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>
    )
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-editor p-4">
      <p className="flex max-w-full items-center gap-2 font-mono text-xs text-muted-foreground">
        <FileAudio
          className="size-icon shrink-0 text-subtle-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="min-w-0 truncate">{name}</span>
      </p>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- A file of the user has no captions to show. */}
      <audio
        {...common}
        className="w-full max-w-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
    </div>
  )
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value))
}
