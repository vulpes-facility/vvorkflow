import { Bell, Info, TriangleAlert, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cn, counted, useClipboardCopy } from '@/shared/lib'
import {
  Button,
  IconButton,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@/shared/ui'
import type { NoticeEntry, NoticeHistory } from '../../model/notices'

interface Props {
  history: NoticeHistory
  selected?: number
  seen: number
  open: boolean
  close: () => void
}

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' })

// Scroll only the list. Scrolling its ancestors can move the window.
function reveal(list: HTMLOListElement | null, index: number) {
  const row = list?.children[index]
  if (!list || !(row instanceof HTMLLIElement)) return
  if (
    row.offsetTop < list.scrollTop ||
    row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight
  )
    list.scrollTop = row.offsetTop
  return row
}

/** The bell and the list that it shares with the current notice. */
export function Notifications({ history, selected, seen, open, close }: Props) {
  const entries = useSyncExternalStore(history.subscribe, history.read)
  const count = open
    ? 0
    : entries.filter((entry) => entry.id > seen && entry.tone !== 'info').length
  const label = count
    ? `Notifications, ${counted(count, 'unseen error')}`
    : 'Notifications'
  const list = useRef<HTMLOListElement>(null)
  const empty = useRef<HTMLParagraphElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const removed = useRef<number | null>(null)
  useLayoutEffect(() => {
    const index = removed.current
    removed.current = null
    if (!open || index === null) return
    // The next entry takes this place, or the previous one is now last.
    const target =
      reveal(list.current, Math.min(index, entries.length - 1)) ?? empty.current
    target?.focus({ preventScroll: true })
  }, [entries, open])
  return (
    <>
      {/* Reserve room for all three digits even with no unseen errors. */}
      <PopoverTrigger
        aria-label={label}
        title={label}
        className="flex h-statusbar w-12 shrink-0 items-center justify-center gap-1 tabular-nums outline-none hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset aria-expanded:bg-hover"
      >
        <Bell className="size-icon-sm" strokeWidth={1.75} aria-hidden />
        {count > 0 && (
          <span className="font-medium text-destructive">{count}</span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        initialFocus={() =>
          reveal(
            list.current,
            entries.findIndex((entry) => entry.id === selected),
          ) ??
          closeButton.current ??
          true
        }
        className="w-md max-w-[min(var(--container-md),var(--available-width))] gap-0 overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <PopoverTitle className="mr-auto">Notifications</PopoverTitle>
          {entries.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                removed.current = 0
                history.clear()
              }}
            >
              Clear all
            </Button>
          )}
          <IconButton
            ref={closeButton}
            icon={X}
            label="Close notifications"
            onClick={close}
          />
        </div>
        {entries.length ? (
          <Entries
            entries={entries}
            list={list}
            remove={(index) => {
              removed.current = index
              history.remove(entries[index].id)
            }}
          />
        ) : (
          <p
            ref={empty}
            tabIndex={-1}
            className="p-3 text-muted-foreground outline-none focus:ring-1 focus:ring-ring focus:ring-inset"
          >
            No notifications yet.
          </p>
        )}
      </PopoverContent>
    </>
  )
}

function Entries({
  entries,
  list,
  remove,
}: {
  entries: readonly NoticeEntry[]
  list: React.Ref<HTMLOListElement>
  remove: (index: number) => void
}) {
  const [attempt, setAttempt] = useState<number>()
  const { copied, failed, copy, reset } = useClipboardCopy()
  return (
    <ol
      ref={list}
      aria-label="Recent notices"
      className="relative max-h-96 min-h-0 divide-y divide-border overflow-y-auto overscroll-contain"
    >
      {entries.map(({ id, source, message, tone, time }, index) => {
        const info = tone === 'info'
        const Icon = info ? Info : TriangleAlert
        return (
          <li
            key={id}
            tabIndex={-1}
            className="space-y-1 px-3 py-2 outline-none focus:ring-1 focus:ring-ring focus:ring-inset"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Icon
                className={cn(
                  'size-icon-sm',
                  info ? 'text-muted-foreground' : 'text-destructive',
                )}
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="sr-only">{info ? 'Information' : 'Error'}</span>
              <span className="font-medium">{source}</span>
              <time
                className="text-muted-foreground tabular-nums"
                dateTime={new Date(time).toISOString()}
              >
                {clock.format(time)}
              </time>
              <div className="ml-auto flex items-center gap-1">
                <span role="status" className="text-muted-foreground">
                  {id === attempt && copied && 'Copied'}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    reset()
                    setAttempt(id)
                    copy(message)
                  }}
                >
                  Copy
                </Button>
                <IconButton
                  icon={X}
                  label={`Remove ${source} notification (${index + 1} of ${entries.length})`}
                  onClick={() => remove(index)}
                />
              </div>
            </div>
            <p className="wrap-anywhere whitespace-pre-wrap select-text">
              {message}
            </p>
            {id === attempt && failed && (
              <p role="alert" className="text-xs text-destructive">
                {failed}
              </p>
            )}
          </li>
        )
      })}
    </ol>
  )
}
