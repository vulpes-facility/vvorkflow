import {
  Check,
  Code,
  Copy,
  Maximize2,
  RotateCw,
  TriangleAlert,
} from 'lucide-react'
import { useState } from 'react'
import { cn, useClipboardCopy } from '@/shared/lib'
import { IconButton } from '@/shared/ui'
import type { BlockAnswer } from '../blocks/block-renderer'
import { canRetry, problemText } from './block-problem'
import { usePreview } from './preview-context'

/** The largest height of a diagram and of a source, in pixels. */
export const maxBlockHeight = 720

// A source of this many lines fills the frame even at the smallest type.
// The browser can keep its place without laying out the lines until near.
function fillsFrame(source: string): boolean {
  let at = -1
  for (let line = 0; line < 100; line += 1) {
    at = source.indexOf('\n', at + 1)
    if (at < 0) return false
  }
  return true
}

const longSource = {
  maxHeight: maxBlockHeight,
  contentVisibility: 'auto',
  containIntrinsicBlockSize: `auto ${maxBlockHeight}px`,
} as const

/**
 * Keep the full source in one code element. Most readers of a long document
 * scroll past the frame without reading its last lines. Let the browser defer
 * their layout, also when the first lines are already on the screen.
 */
function Source({ text, reading }: { text: string; reading: boolean }) {
  const first = 160
  let line = 0
  let start = -1
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    if (++line === first) start = at + 1
  }
  if (line < first * 2) return <code>{text}</code>
  const height = line - first + (text.endsWith('\n') ? 0 : 1)
  return (
    <code>
      {text.slice(0, start)}
      <span
        className="inline-block align-top"
        style={
          reading
            ? undefined
            : {
                contentVisibility: 'auto',
                containIntrinsicBlockSize: `auto ${height}lh`,
              }
        }
      >
        {text.slice(start)}
      </span>
    </code>
  )
}

/** The props of the frame of a block. */
interface BlockFrameProps {
  /** Whether the frame is near the visible part of the document. */
  near: boolean
  /** The kind of the block, such as `Formula`, for assistive technology. */
  name: string
  source: string
  answer?: BlockAnswer
  retry: () => void
  /** Takes the element that tells the place of the block. */
  place: (element: HTMLElement | null) => void
  /**
   * The picture: of the source of now, or the last one while the user types.
   * Without it, the source shows.
   */
  picture?: React.ReactNode
  /** Opens the picture in a larger view; none for a block without one. */
  onOpen?: () => void
}

/**
 * A block of a document that shows as a picture: the picture or its source,
 * the reason when there is no picture, and the buttons.
 *
 * The buttons lie over the top corner, and show with the pointer over the
 * block or with the focus in it, which a touch gives. While an earlier
 * picture stays in its place, the reason lies over the bottom edge, so that
 * nothing moves while the user types.
 */
export function BlockFrame({
  near,
  name,
  source,
  answer,
  retry,
  place,
  picture,
  onOpen,
}: BlockFrameProps) {
  const { touch } = usePreview()
  const [open, setOpen] = useState(false)
  // WebKit can move the last line when it puts a scroller back. Keep the
  // scroller once the reader has moved inside the source.
  const [reading, setReading] = useState(false)
  const { copied, failed, copy, reset } = useClipboardCopy()
  const problem = answer?.kind === 'problem' ? answer : undefined
  const drawn = picture !== undefined && !open
  const long = !drawn && !reading && fillsFrame(source)
  const read = long ? () => setReading(true) : undefined
  return (
    <div
      ref={place}
      role="group"
      aria-label={name}
      onPointerLeave={reset}
      className="group/block relative my-4"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The block scrolls inside itself, and the keyboard can reach it (SC 2.1.1).
        tabIndex={0}
        onFocus={read}
        onScroll={read}
        // A long source scrolls inside itself, so that the page moves little when
        // the picture takes its place.
        style={
          drawn ? undefined : long ? longSource : { maxHeight: maxBlockHeight }
        }
        className={cn(
          'rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring',
          // Far from the screen, give up the layer that scrolls a long source.
          // Keep the text and the scroll position. A keyboard can focus it
          // before the observer sees the change.
          long && !near
            ? 'overflow-hidden focus:overflow-auto'
            : 'overflow-x-auto',
          // The space takes the ink outside the box of a formula, which
          // would scroll else.
          drawn ? 'py-2' : 'bg-muted p-3',
        )}
      >
        {drawn ? (
          picture
        ) : (
          <pre className="font-mono text-xs leading-normal">
            <Source text={source} reading={reading} />
          </pre>
        )}
      </div>
      {problem && (
        <div
          role="alert"
          className={cn(
            'flex items-start gap-1.5 rounded-md bg-editor px-2 py-1 text-xs text-destructive',
            drawn && 'absolute inset-x-0 bottom-0 border border-border',
          )}
        >
          <TriangleAlert
            className="mt-0.5 size-icon-sm shrink-0"
            strokeWidth={1.75}
            aria-hidden
          />
          {/* The font makes one arrow of the characters `-->` of a source. */}
          <span className="min-w-0 wrap-anywhere whitespace-pre-wrap [font-variant-ligatures:none]">
            {problemText(problem)}
          </span>
        </div>
      )}
      <div
        className={cn(
          'pointer-events-none absolute top-1 right-1 flex gap-0.5 rounded-md border border-border bg-editor p-0.5 opacity-0 group-focus-within/block:pointer-events-auto group-focus-within/block:opacity-100 group-hover/block:pointer-events-auto group-hover/block:opacity-100',
          touch && 'z-10 [&_button]:size-12',
        )}
      >
        {problem && canRetry(problem) && (
          <IconButton icon={RotateCw} label="Draw again" onClick={retry} />
        )}
        {onOpen && (
          <IconButton icon={Maximize2} label="Open larger" onClick={onOpen} />
        )}
        {picture !== undefined && (
          <IconButton
            icon={Code}
            label="Show source"
            pressed={open}
            onClick={() => setOpen(!open)}
          />
        )}
        <IconButton
          icon={copied ? Check : Copy}
          label={failed ?? (copied ? 'Copied' : 'Copy source')}
          onClick={() => copy(source)}
        />
      </div>
    </div>
  )
}
