import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Plus } from 'lucide-react'
import { cn } from '@/shared/lib'
import type { ShownStore } from './use-explorer-drag'

/** The layer of a drag: fixed and never a target, so the layout never moves. */
export function ExplorerDragLayer({ store }: { store: ShownStore }) {
  const shown = useSyncExternalStore(store.subscribe, store.get)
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
        className="fixed flex items-center gap-1 rounded-md border border-border bg-popover px-2 py-0.5 text-xs whitespace-nowrap text-popover-foreground shadow-overlay"
        style={{ left: shown.x + 14, top: shown.y + 14 }}
      >
        <span>{shown.label}</span>
        {shown.copy && (
          // A copy shows in words, not only in color.
          <span className="flex items-center gap-0.5 rounded-sm bg-primary px-1 text-primary-foreground">
            <Plus aria-hidden className="size-3" />
            Copy
          </span>
        )}
        {shown.hint && (
          <span className="text-muted-foreground">{shown.hint}</span>
        )}
      </div>
    </div>,
    document.body,
  )
}
