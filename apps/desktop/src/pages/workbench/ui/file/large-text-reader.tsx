import { useEffect, useRef, useState } from 'react'
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  FileText,
  RefreshCw,
} from 'lucide-react'
import { errorText } from '@/shared/lib'
import { Button, EmptyState, IconButton, Input } from '@/shared/ui'
import type { ReadRange } from '../../model/files'
import {
  FileChanged,
  readTextPart,
  type TextPart,
} from '../../model/large-text'

const changed = 'The file changed on disk. Reload to read the new version.'

/** The range reader has no editor handle, document key, draft or write port. */
export function LargeTextReader({
  message,
  read,
  revision,
  refreshError,
  diff,
  line,
}: {
  message: string
  read: ReadRange
  revision?: string
  refreshError?: string
  diff?: boolean
  line?: number
}) {
  const [part, show] = useState<TextPart & { watched?: string }>()
  const [loading, wait] = useState(false)
  const [failure, fail] = useState<string>()
  const [conflict, mark] = useState(false)
  // A manual reload can be newer than the last watch notification.
  const stale =
    conflict ||
    (part !== undefined &&
      revision !== undefined &&
      part.watched !== revision &&
      part.revision !== revision)
  const serial = useRef(0)
  const content = useRef<HTMLPreElement>(null)
  const scroll = useRef(0)
  useEffect(
    () => () => {
      serial.current++
    },
    [],
  )

  async function open(
    index: number,
    action: 'move' | 'reload' | 'last' = 'move',
  ) {
    if (loading) return
    const ticket = ++serial.current
    const top = action === 'reload' ? (content.current?.scrollTop ?? 0) : 0
    wait(true)
    fail(undefined)
    try {
      const next = await readTextPart(
        read,
        index,
        action === 'move' ? part?.revision : undefined,
        action === 'last',
      )
      if (serial.current !== ticket) return
      scroll.current = top
      show({ ...next, watched: revision })
      mark(false)
    } catch (error) {
      if (serial.current !== ticket) return
      if (error instanceof FileChanged) mark(true)
      else fail(errorText(error))
    } finally {
      if (serial.current === ticket) wait(false)
    }
  }
  useEffect(() => {
    if (content.current && part) content.current.scrollTop = scroll.current
  }, [part])

  const warning = failure ?? refreshError ?? (stale ? changed : undefined)
  const note = diff
    ? 'Only the working file is available. Comparison is unavailable.'
    : line
      ? `Line ${line} cannot be selected in this view.`
      : undefined
  if (!part)
    return (
      <section
        aria-label="Open large text file"
        className="flex h-full items-center justify-center overflow-auto bg-editor"
      >
        <EmptyState icon={FileText} title={message}>
          <p className="text-ui text-muted-foreground">
            Read this file in parts without editing or saving it. {note}
          </p>
          {warning && (
            <p role="alert" className="text-ui">
              {warning}
            </p>
          )}
          {loading ? (
            <Button
              variant="outline"
              onClick={() => {
                serial.current++
                wait(false)
              }}
            >
              Cancel
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void open(0, 'reload')}>
              {failure || stale ? 'Reload' : 'Open'}
            </Button>
          )}
        </EmptyState>
      </section>
    )
  const first = part.index === 0
  const end = part.index + 1 === part.count
  const disabled = loading || stale
  const go = (index: number) => {
    if (
      !disabled &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < part.count &&
      index !== part.index
    )
      void open(index)
  }
  return (
    <section
      aria-label="Large text file"
      className="flex h-full min-w-0 flex-col bg-editor text-ui text-foreground"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-hairline px-2 py-1">
        <span className="mr-2 text-muted-foreground">Read-only</span>
        <IconButton
          label="First part"
          icon={ChevronFirst}
          disabled={disabled || first}
          onClick={() => go(0)}
        />
        <IconButton
          label="Previous part"
          icon={ChevronLeft}
          disabled={disabled || first}
          onClick={() => go(part.index - 1)}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const field = event.currentTarget.elements.namedItem(
              'part',
            ) as HTMLInputElement
            go(field.valueAsNumber - 1)
          }}
        >
          <Input
            key={part.index}
            className="h-7 w-20 bg-editor px-1"
            aria-label="Part number"
            type="number"
            name="part"
            min={1}
            max={part.count}
            disabled={disabled}
            defaultValue={part.index + 1}
            onBlur={(event) => {
              event.currentTarget.value = String(part.index + 1)
            }}
          />
        </form>
        <span>of {part.count}</span>
        <IconButton
          label="Next part"
          icon={ChevronRight}
          disabled={disabled || end}
          onClick={() => go(part.index + 1)}
        />
        <IconButton
          label="Last part"
          icon={ChevronLast}
          disabled={loading || (end && !stale)}
          onClick={() => void open(part.count - 1, 'last')}
        />
        <IconButton
          label="Reload"
          icon={RefreshCw}
          disabled={loading}
          onClick={() => void open(part.index, 'reload')}
        />
        <span
          role="status"
          className="ml-auto text-xs text-muted-foreground tabular-nums"
        >
          {loading
            ? 'Reading…'
            : part.size
              ? `Bytes ${(part.start + 1).toLocaleString()}–${part.end.toLocaleString()} of ${part.size.toLocaleString()}`
              : 'Empty file'}
        </span>
      </div>
      {note && <p className="px-3 py-1 text-muted-foreground">{note}</p>}
      {warning && (
        <p role="alert" className="px-3 py-1">
          {warning}
        </p>
      )}
      <pre
        role="region"
        tabIndex={0}
        data-tab-focus
        aria-label="File content"
        ref={content}
        className="min-h-0 flex-1 overflow-auto p-3 font-mono wrap-anywhere whitespace-pre-wrap select-text focus-visible:outline-ring"
      >
        {part.content}
      </pre>
    </section>
  )
}
