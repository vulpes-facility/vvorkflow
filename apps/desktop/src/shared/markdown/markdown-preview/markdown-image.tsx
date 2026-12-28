import { ImageOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { classifyImageSource } from '../markdown-urls'
import { usePreview } from './preview-context'

/**
 * An image of a document. A remote image loads only when the preview allows
 * it. A local image loads from the URL that `resolveImage` gives. A source
 * with another scheme, such as `data:`, never loads. In each other case, and
 * when the image fails, the place shows a placeholder of one line with an icon
 * and the host (or the path, or the scheme) as data. An image far from the
 * visible part of the preview gives its element back, so that the browser
 * can release its pixels, and its place keeps the size of the image.
 */
export function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const { touch, remoteImages, resolveImage, nearness } = usePreview()
  // The URL that failed, so that a new URL gets a new try.
  const [failedUrl, setFailedUrl] = useState<string>()
  // Near at first: the browser loads only the images near the screen
  // (`loading="lazy"`), and the far ones give their elements back at once.
  const [near, setNear] = useState(true)
  const [element, setElement] = useState<Element | null>(null)
  useEffect(
    () => (element ? nearness?.watch(element, setNear) : undefined),
    [element, nearness],
  )
  if (!src) return null
  const source = classifyImageSource(src)

  let url: string | undefined
  let label: string
  if (source.kind === 'remote') {
    label = source.host
    if (remoteImages) url = source.url
  } else if (source.kind === 'local') {
    if (touch) return <span>{alt || source.path}</span>
    label = source.path
    url = resolveImage?.(source.path)
  } else {
    label = `${source.scheme}:`
  }

  if (!url || failedUrl === url)
    return (
      <span
        role="img"
        aria-label={alt ? `${alt} (${label})` : label}
        className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-border px-2 align-middle font-mono text-xs text-muted-foreground"
      >
        <ImageOff
          className="size-icon-sm shrink-0 text-subtle-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    )
  const size = nearness?.sizes.get(url)
  if (!near)
    return (
      <span
        ref={setElement}
        role="img"
        aria-label={alt ?? ''}
        style={
          size && {
            width: size.width,
            aspectRatio: `${size.width} / ${size.height}`,
          }
        }
        className="inline-block max-w-full rounded-sm align-middle"
      />
    )
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The image takes no input: it only starts no drag.
    <img
      ref={setElement}
      src={url}
      alt={alt ?? ''}
      width={size?.width}
      height={size?.height}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        const { naturalWidth: width, naturalHeight: height } =
          event.currentTarget
        if (width && height) nearness?.sizes.set(url, { width, height })
      }}
      onError={() => setFailedUrl(url)}
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
      className="inline-block h-auto max-w-full rounded-sm align-middle"
    />
  )
}
