import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Plus } from 'lucide-react'
import { cn } from '@/shared/lib'
import { badgeRoom, badgeStart } from '../../model/explorer-drag'
import type { ShownStore } from './use-explorer-drag'

/** The layer of a drag: fixed and never a target, so the layout never moves. */
export function ExplorerDragLayer({ store }: { store: ShownStore }) {
  const shown = useSyncExternalStore(store.subscribe, store.get)
  const badge = useRef<HTMLDivElement>(null)
  // The badge stays in the window: no wider than its room, before the
  // pointer near the right or the bottom edge, and after it elsewhere.
  useLayoutEffect(() => {
    const element = badge.current
    if (!element || !shown) return
    element.style.maxWidth = `min(var(--vv-drag-badge-max-w), ${badgeRoom(window.innerWidth)}px)`
    const { width, height } = element.getBoundingClientRect()
    element.style.left = `${badgeStart(shown.x, width, window.innerWidth)}px`
    element.style.top = `${badgeStart(shown.y, height, window.innerHeight)}px`
  })
  if (!shown) return null
  return createPortal(
    <div aria-hidden className="pointer-events-none fixed inset-0 z-50">
      {shown.box && (
        <div
          className={cn(
            'fixed',
            shown.row
              ? 'ring-2 ring-indicator ring-inset'
              : 'border-2 border-indicator bg-selection/20',
          )}
          style={shown.box}
        />
      )}
      <div
        ref={badge}
        className="fixed flex flex-wrap items-center gap-x-1 rounded-md border border-border bg-popover px-2 py-0.5 text-xs text-popover-foreground shadow-overlay"
      >
        {/* A long name ends with an ellipsis, so the action stays in view. */}
        <span className="max-w-full min-w-0 truncate">{shown.label}</span>
        {shown.copy && (
          // A copy shows in words, not only in color.
          <span className="flex shrink-0 items-center gap-0.5 rounded-sm bg-primary px-1 whitespace-nowrap text-primary-foreground">
            <Plus aria-hidden className="size-3" />
            Copy
          </span>
        )}
        {shown.hint && (
          <span className="min-w-0 text-muted-foreground">{shown.hint}</span>
        )}
      </div>
    </div>,
    document.body,
  )
}
