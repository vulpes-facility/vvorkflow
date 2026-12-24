import { cn } from '@/shared/lib'
import type { SearchMatch } from './search'

/**
 * The preview of a match in one line, as the Search view of the desktop and
 * Android show it: the start of a long prefix truncates, so the match stays
 * in view, and the rest of the line truncates at the end.
 */
export function MatchPreview({
  match: { preview, start, length },
  className,
}: {
  match: SearchMatch
  className?: string
}) {
  // A nonbreaking space at the end of the prefix keeps the gap next to the
  // match in the right-to-left box.
  const lead = preview.slice(0, start).trimStart()
  return (
    <span
      title={preview}
      className={cn(
        'flex min-w-0 flex-1 items-baseline overflow-hidden font-mono whitespace-pre',
        className,
      )}
    >
      {lead && (
        <span
          dir="rtl"
          className="max-w-1/3 shrink-0 overflow-hidden text-ellipsis"
        >
          <bdi>{lead.replace(/ $/, '\u00a0')}</bdi>
        </span>
      )}
      <mark className="min-w-0 overflow-hidden rounded-xs bg-editor-match font-semibold text-ellipsis text-foreground">
        {preview.slice(start, start + length)}
      </mark>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">
        {preview.slice(start + length)}
      </span>
    </span>
  )
}
