import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { useClipboardCopy } from '@/shared/lib'
import { ContextMenu, ContextMenuContent, ContextMenuItem } from '@/shared/ui'
import { useBackLayer } from '../model/back'
import { bindPen, type SelectableText } from '../model/pen'

interface Selection {
  text: SelectableText
  value: string
  anchor: { getBoundingClientRect: () => DOMRect }
}

/** A pen button or a secondary click opens actions for the selected text. */
export function SelectionMenu({
  host,
  current,
}: {
  host: RefObject<HTMLElement | null>
  current: () => SelectableText | undefined
}) {
  const [selection, setSelection] = useState<Selection>()
  const { failed, copy, reset } = useClipboardCopy()
  const latest = useEffectEvent(current)
  const close = () => setSelection(undefined)
  useBackLayer(selection && close)
  useEffect(() => {
    const node = host.current
    if (!node) return
    const binding = new AbortController()
    bindPen(
      node,
      () => latest(),
      (text, { x, y }) => {
        reset()
        const rect = new DOMRect(x, y)
        setSelection({
          text,
          value: text.selection(),
          anchor: { getBoundingClientRect: () => rect },
        })
      },
      binding.signal,
    )
    return () => binding.abort()
  }, [host, reset])
  return (
    <>
      <ContextMenu
        open={!!selection}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <ContextMenuContent
          anchor={selection?.anchor}
          aria-label="Text actions"
          finalFocus={() => selection?.text.input ?? null}
        >
          <ContextMenuItem
            className="h-12 text-lg"
            disabled={!selection?.value}
            onClick={() => {
              if (selection?.value) copy(selection.value)
            }}
          >
            Copy
          </ContextMenuItem>
          <ContextMenuItem
            className="h-12 text-lg"
            onClick={() => selection?.text.selectAll()}
          >
            Select all
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {failed && (
        <p role="alert" className="px-4 text-destructive">
          {failed}
        </p>
      )}
    </>
  )
}
