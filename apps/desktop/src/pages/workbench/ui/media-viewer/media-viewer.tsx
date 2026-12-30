import { FileAudio } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ImageViewer } from '@/shared/image-viewer'
import { ErrorMark } from '@/shared/ui'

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
