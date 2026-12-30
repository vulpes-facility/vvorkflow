import { ImageOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { imageBox, type DocumentSize } from '../image-size'
import { imageView, loadFailure } from '../image-view'
import { classifyImageSource, type ImageSource } from '../markdown-urls'
import { usePreview } from './preview-context'

/**
 * An image of a document. A remote image loads only when the preview allows
 * it. A local image loads from the URL that `resolveImage` gives. A source
 * with another scheme, such as `data:`, never loads. When an image does not
 * show, its place tells the reason with the path, the host or the scheme as
 * data. An image far from the visible part of the preview gives its element
 * back, so that the browser can release its pixels, and its place keeps the
 * size of the image. An image for one color scheme shows only in that scheme.
 */
export function MarkdownImage({
  src,
  alt,
  width,
  height,
  'data-scheme': scheme,
}: React.ComponentProps<'img'> & { 'data-scheme'?: string }) {
  const { touch, scheme: shown } = usePreview()
  if (typeof src !== 'string' || !src) return null
  if (scheme && scheme !== shown) return null
  const source = classifyImageSource(src)
  // The phone asks the PC for no image of a document.
  if (touch && source.kind === 'local') return <span>{alt || source.path}</span>
  const size = { width, height: height as DocumentSize['height'] }
  return <ImagePlace source={source} alt={alt ?? ''} size={size} />
}

function ImagePlace({
  source,
  alt,
  size,
}: {
  source: ImageSource
  alt: string
  size: DocumentSize
}) {
  const preview = usePreview()
  const { nearness, onImageError } = preview
  // The URL that failed, so that a new URL gets a new try.
  const [failedUrl, setFailedUrl] = useState<string>()
  // Near at first: the browser loads only the images near the screen
  // (`loading="lazy"`), and the far ones give their elements back at once.
  const [near, setNear] = useState(true)
  // One question for each run of failures, so that a file that changes during
  // each load is not read again and again.
  const asked = useRef(false)
  const [element, setElement] = useState<Element | null>(null)
  useEffect(
    () => (element ? nearness?.watch(element, setNear) : undefined),
    [element, nearness],
  )
  const view = imageView(source, preview)
  const url = view.kind === 'image' ? view.url : undefined
  // A file that was gone, and came back at the same state, has the same URL.
  if (failedUrl !== undefined && failedUrl !== url) setFailedUrl(undefined)

  if (view.kind === 'loading')
    return (
      <span
        role="img"
        aria-label={alt || view.label}
        className="inline-block h-6 align-middle"
      />
    )
  if (view.kind === 'problem' || failedUrl === view.url) {
    const why = view.kind === 'problem' ? view.reason : loadFailure(source)
    const text = `${why}: ${view.label}`
    return (
      <span
        role="img"
        aria-label={alt ? `${alt} (${text})` : text}
        className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-md border border-border px-2 align-middle text-xs text-muted-foreground"
      >
        <ImageOff
          className="size-icon-sm shrink-0 text-subtle-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="min-w-0 wrap-anywhere">
          {why}: <span className="font-mono">{view.label}</span>
        </span>
      </span>
    )
  }
  const box = imageBox(size, nearness?.sizes.get(view.url))
  if (!near)
    return (
      <span
        ref={setElement}
        role="img"
        aria-label={alt}
        style={box}
        className="inline-block max-w-full rounded-sm align-middle"
      />
    )
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The image takes no input: it only starts no drag.
    <img
      ref={setElement}
      src={view.url}
      alt={alt}
      style={box}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        asked.current = false
        const { naturalWidth: width, naturalHeight: height } =
          event.currentTarget
        if (width && height) nearness?.sizes.set(view.url, { width, height })
      }}
      onError={() => {
        setFailedUrl(view.url)
        if (source.kind === 'local' && !asked.current)
          onImageError?.(source.path)
        asked.current = true
      }}
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
      className="inline-block h-auto max-w-full rounded-sm object-contain align-middle"
    />
  )
}
