import { Maximize2, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { cn, commandKey, listenToPinch, type WheelZoom } from '@/shared/lib'
import { IconButton } from '@/shared/ui'
import {
  fitScale,
  imageWheelZoom,
  MAX_SCALE,
  maxDrawingScale,
  stepScale,
  wheelScale,
  zoomKeyAction,
  type Zoom,
} from './image-zoom'

interface ImageAnchor {
  x: number
  y: number
  at: { x: number; y: number }
}

/** The props of the image viewer. */
export interface ImageViewerProps {
  src: string
  name: string
  /** False for a hidden viewer, which gives up the source. */
  active?: boolean
  /** On macOS, take Option with the wheel and WebKit pinch gestures. */
  mac: boolean
  /**
   * The image is a drawing for this theme and not pixels: it has no
   * checkerboard, and its scale has a lower limit.
   */
  drawing?: boolean
  /** Touch targets, as on Android. */
  touch?: boolean
  onError: () => void
}

const pointOf = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY })

/**
 * An image that fits the view, with its zoom: buttons, the keys `+`, `-` and
 * `0`, the wheel with Ctrl, or with Option on macOS, and a pinch of a touchpad
 * or of two fingers.
 */
export function ImageViewer({
  src,
  name,
  active = true,
  mac,
  drawing = false,
  touch = false,
  onError,
}: ImageViewerProps) {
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
  const max = drawing && natural ? maxDrawingScale(natural) : MAX_SCALE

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
    (at: { x: number; y: number }, zoom: WheelZoom, previous?: ImageAnchor) => {
      // WebKit rounds the scroll position. Measuring the same point again
      // for each small change would add the rounding errors of the pinch.
      const point =
        previous && previous.at.x === at.x && previous.at.y === at.y
          ? previous
          : anchorAt(at)
      zoomTo(
        { kind: 'scale', scale: wheelScale(zoomed.current, zoom, max) },
        point,
      )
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
      zoomAt(pointOf(event), zoom)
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
      pinch.point = zoomAt(
        pointOf(change),
        { scale: scale / pinch.scale },
        pinch.point,
      )
      pinch.scale = scale
    }
    const controller = new AbortController()
    const options = { passive: false, signal: controller.signal }
    element.addEventListener('wheel', wheel, options)
    listenToPinch(
      element,
      (scale, center) => {
        zoomAt(center, { scale })
        return true
      },
      controller.signal,
    )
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
    else zoomTo({ kind: 'scale', scale: stepScale(scale, action, max) })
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
      // WebKit gives the focus of a pressed button to its nearest element
      // that takes one, so the keys go on to work after a press.
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col bg-editor outline-none"
    >
      <div
        className={cn(
          'flex h-8 shrink-0 items-center gap-0.5 border-b border-hairline px-2',
          touch && 'h-14 gap-2 [&_button]:size-12',
        )}
      >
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
        className="min-h-0 flex-1 touch-pan-x touch-pan-y overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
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
                    imageRendering:
                      scale >= 2 && !drawing ? 'pixelated' : undefined,
                  }
                : undefined
            }
            className={cn(
              'm-auto max-w-none',
              !drawing && 'checkerboard',
              !natural && 'invisible',
            )}
          />
        </div>
      </div>
    </div>
  )
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value))
}
