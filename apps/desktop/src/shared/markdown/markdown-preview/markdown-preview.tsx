import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { ImageDown } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import type { Drawing } from '@/shared/image-viewer'
import { cn, usePageColorScheme } from '@/shared/lib'
import { IconButton } from '@/shared/ui'
import type { BlockRenderer } from '../blocks/block-renderer'
import { windowRenderer } from '../blocks/window-renderer'
import type { LocalImage } from '../image-view'
import type { MarkdownDocument } from '../markdown-document'
import { countRemoteImages } from '../markdown-urls'
import { scaledType, useReadingPlace } from './preview-scale'
import { markdownComponents } from './markdown-components'
import { Nearness } from './nearness'
import { PreviewContext, type PreviewState } from './preview-context'
import { WeightBudget } from './weight-budget'

/** The props of the Markdown preview. */
export interface MarkdownPreviewProps {
  /** Touch controls, heading links and text in place of local images. */
  touch?: boolean
  /**
   * The scale of the type, for a zoom of the text: it multiplies each font
   * size of the preview, its headings included, and the line heights follow
   * the font sizes. The lines wrap again at the width of the preview, and the
   * block at the top stays at the top.
   */
  scale?: number
  initialTop?: number
  onScroll?: (change: { top: number }) => void
  /** The parsed document, which `useMarkdown` parses once for each change of its text. */
  markdown: MarkdownDocument
  /**
   * Gives the URL that shows a local image, from its path as the document
   * wrote it, or the reason why there is none. Without it, the document is
   * outside the worktrees, so each local image is a placeholder.
   */
  resolveImage?: (path: string) => LocalImage
  /**
   * Called with the path of a local image, as the document wrote it, whose
   * URL did not load, so that the host can look for the file again.
   */
  onImageError?: (path: string) => void
  /**
   * True loads the remote images. False shows a placeholder in the place of
   * each one, and makes no request.
   */
  remoteImages: boolean
  /**
   * Called when the user allows the remote images of this document. Without
   * it, the preview has no control to allow them.
   */
  onAllowRemoteImages?: () => void
  /**
   * Called with the URL of a link that the user activates. The preview never
   * navigates by itself.
   */
  onOpenLink?: (url: string) => void
  /**
   * Called with a diagram that the user opens larger. Without it, a diagram
   * has no control for it.
   */
  onOpenDrawing?: (drawing: Drawing) => void
  /** Renders the formulas and the diagrams; the renderer of the window without it. */
  blocks?: BlockRenderer
}

/**
 * The Markdown preview of a document, as a tab of the editor area.
 *
 * - GitHub Flavored Markdown: tables, task lists (read-only), strikethrough,
 *   autolinks, and footnotes. A footnote link scrolls and moves the focus
 *   inside the preview, and does not change the URL of the window.
 * - The preview removes raw HTML, so a script, a frame, a style, and an event
 *   handler have no effect. A link with a scheme other than `http`, `https`,
 *   or `mailto` is plain text. It never navigates by itself: it calls
 *   `onOpenLink`.
 * - A remote image makes no request while `remoteImages` is false. Its place
 *   shows the host name. With `onAllowRemoteImages` and at least one remote
 *   image in the document, a button at the top allows them.
 * - The place of an image that does not show tells the reason and the path.
 * - An image keeps its element and its decoded pixels only near the visible
 *   part of the preview ({@link Nearness}).
 * - A formula or a diagram shows in its place when it is near the visible
 *   part. Its source shows until then, and with the reason when it cannot
 *   show. A diagram is an image, which `onOpenDrawing` shows larger.
 * - It is a scroll region that takes the focus, and its text can be selected.
 */
export function MarkdownPreview({
  touch = false,
  scale,
  initialTop,
  onScroll,
  markdown,
  resolveImage,
  onImageError,
  remoteImages,
  onAllowRemoteImages,
  onOpenLink,
  onOpenDrawing,
  blocks,
}: MarkdownPreviewProps) {
  const region = useRef<HTMLDivElement>(null)
  const start = useRef(initialTop)
  const remember = useReadingPlace(region, scale)
  const [nearness] = useState(() => new Nearness())
  const [budget] = useState(() => new WeightBudget())
  // Before the effects of the images, which watch the scroll area.
  useLayoutEffect(() => nearness.attach(region.current), [nearness])
  // A scaled preview keeps its place itself, the same way in each browser.
  const type = useMemo(
    () =>
      scale === undefined
        ? undefined
        : { ...scaledType(scale), overflowAnchor: 'none' as const },
    [scale],
  )
  useLayoutEffect(() => {
    const node = region.current
    if (!node || !start.current) return
    const restore = () => {
      if (node.clientHeight) {
        node.scrollTop = start.current ?? 0
        observer.disconnect()
      }
    }
    const observer = new ResizeObserver(restore)
    observer.observe(node)
    restore()
    return () => observer.disconnect()
  }, [])
  const { prefix } = markdown
  const remoteCount = countRemoteImages(markdown.images)
  const content = useMemo(
    () =>
      toJsxRuntime(markdown.tree, {
        Fragment,
        jsx,
        jsxs,
        components: markdownComponents,
        ignoreInvalidStyle: true,
        passKeys: true,
        passNode: true,
      }),
    [markdown.tree],
  )
  const scheme = usePageColorScheme()
  const context = useMemo<PreviewState>(
    () => ({
      region,
      touch,
      scheme,
      prefix,
      remoteImages,
      resolveImage,
      onImageError,
      onOpenLink,
      onOpenDrawing,
      nearness,
      blocks: blocks ?? windowRenderer(),
      budget,
    }),
    [
      touch,
      scheme,
      prefix,
      remoteImages,
      resolveImage,
      onImageError,
      onOpenLink,
      onOpenDrawing,
      nearness,
      blocks,
      budget,
    ],
  )

  return (
    <PreviewContext.Provider value={context}>
      {/* The scroll area takes the focus, so that the keyboard can scroll it. */}
      <div
        ref={region}
        onScroll={(event) => {
          remember()
          onScroll?.({ top: event.currentTarget.scrollTop })
        }}
        style={type}
        role="region"
        data-tab-focus
        aria-label="Markdown preview"
        tabIndex={0}
        className={cn(
          'h-full overflow-auto bg-editor text-sm leading-relaxed text-foreground outline-none select-text focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
          touch && 'min-h-0 flex-1 text-lg',
        )}
      >
        <article className="w-full px-4 py-5 wrap-anywhere">
          {onAllowRemoteImages && !remoteImages && remoteCount > 0 && (
            <div className="mb-4 flex justify-end">
              <IconButton
                icon={ImageDown}
                label={`Load remote images (${remoteCount})`}
                onClick={() => {
                  // The button goes away, so the focus moves to the region first.
                  region.current?.focus()
                  onAllowRemoteImages()
                }}
              />
            </div>
          )}
          {/* The preview checks each URL itself, in the elements of the tree. */}
          {content}
        </article>
      </div>
    </PreviewContext.Provider>
  )
}
