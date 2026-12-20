import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

/**
 * A section of a side bar view, which folds as a whole
 * (docs/conventions/design.md, "Side bar views"). Its state stays in memory
 * only: the section is open each time the view opens.
 */
export function SideBarSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(true)
  const Arrow = open ? ChevronDown : ChevronRight
  return (
    <section
      aria-label={title}
      className="border-b border-hairline pb-2 last:border-b-0"
    >
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 w-full items-center gap-1 px-2 text-left font-medium hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Arrow
            aria-hidden
            className="size-icon-sm shrink-0 text-muted-foreground"
          />
          {title}
        </button>
      </h3>
      {open && children}
    </section>
  )
}
