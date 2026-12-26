import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react'

/**
 * A section of a side bar view, which folds as a whole
 * (docs/conventions/design.md, "Side bar views"). Each section that folds in
 * the side bar uses it. Its state stays in memory only: the section is open
 * each time the view opens.
 */
export function SideBarSection({
  title,
  count,
  busy,
  actions,
  open,
  onOpenChange,
  children,
}: {
  title: string
  /** The number of items of the section, at the end of its header. */
  count?: number
  /**
   * Whether the section reads its items again: a spinner takes the place of
   * the count, and the name of the header ends with "Refreshing".
   */
  busy?: boolean
  /** The controls of the section, at the end of its header. */
  actions?: ReactNode
  /** Whether the section is open, when its owner keeps the state. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}) {
  const [own, setOwn] = useState(true)
  const shown = open ?? own
  const Arrow = shown ? ChevronDown : ChevronRight
  return (
    <section
      data-slot="side-bar-section"
      aria-label={title}
      className="min-w-0 border-b border-hairline pb-2 last:border-b-0"
    >
      <h3 className="flex items-center gap-1 pr-2">
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => (onOpenChange ?? setOwn)(!shown)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-1 px-2 text-left font-medium hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Arrow
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground"
          />
          <span className="truncate">{title}</span>
          {/* The spinner and the count share one place, so that a refresh moves nothing. */}
          {busy ? (
            <span className="ml-auto flex min-w-4 shrink-0 justify-end text-muted-foreground">
              <LoaderCircle
                aria-hidden
                className="size-icon-sm motion-safe:animate-spin"
              />
              <span className="sr-only">Refreshing</span>
            </span>
          ) : (
            count !== undefined && (
              <span className="ml-auto min-w-4 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
                {count}
              </span>
            )
          )}
        </button>
        {actions}
      </h3>
      {shown && children}
    </section>
  )
}
