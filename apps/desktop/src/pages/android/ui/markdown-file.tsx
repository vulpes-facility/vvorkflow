import { useRef } from 'react'
import { MarkdownPreview, pathOfUrl, useMarkdown } from '@/shared/markdown'
import { usePinchZoom } from './pinch-zoom'

export function MarkdownFile({
  text,
  openPath,
  confirmLink,
  scale,
  zoom,
}: {
  text: string
  /** Follows the path of a link with no host. */
  openPath: (path: string) => void
  confirmLink: (url: string) => void
  /** The scale of the type (docs/architecture/android.md, "Text size"). */
  scale: number
  /** Takes a step of the zoom, for a pinch. */
  zoom: (step: 1 | -1) => void
}) {
  const markdown = useMarkdown(text)
  const area = useRef<HTMLDivElement>(null)
  usePinchZoom(area, zoom)
  return (
    // A pinch zooms the text, and one finger scrolls it.
    <div
      ref={area}
      className="flex min-h-0 flex-1 touch-pan-x touch-pan-y flex-col"
    >
      {markdown && (
        <MarkdownPreview
          touch
          scale={scale}
          markdown={markdown}
          remoteImages={false}
          onOpenLink={(url) => {
            if (/^https?:\/\//i.test(url)) return confirmLink(url)
            const target = pathOfUrl(url)
            if (target) openPath(target)
          }}
        />
      )}
    </div>
  )
}
