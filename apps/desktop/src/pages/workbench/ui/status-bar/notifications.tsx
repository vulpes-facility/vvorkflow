import { Bell, Info, TriangleAlert, X } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { cn, useClipboardCopy } from '@/shared/lib'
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

/** The bell and the list that it shares with the current notice. */
export function Notifications({ history, selected, seen, open, close }: Props) {
  const entries = useSyncExternalStore(history.subscribe, history.read)
  const count = open
    ? 0
    : entries.filter((entry) => entry.id > seen && entry.tone !== 'info').length
  const label = count
    ? `Notifications, ${count} unseen error${count === 1 ? '' : 's'}`
    : 'Notifications'
  const target = useRef<HTMLLIElement>(null)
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
        initialFocus={() => {
          // Scroll only the list. Scrolling its ancestors can move the window.
          const row = target.current
          if (row?.parentElement) row.parentElement.scrollTop = row.offsetTop
          return row ?? true
        }}
        className="w-md max-w-[min(var(--container-md),var(--available-width))] gap-0 overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
          <PopoverTitle>Notifications</PopoverTitle>
          <IconButton icon={X} label="Close notifications" onClick={close} />
        </div>
        {entries.length ? (
          <Entries entries={entries} target={target} selected={selected} />
        ) : (
          <p className="p-3 text-muted-foreground">No notifications yet.</p>
        )}
      </PopoverContent>
    </>
  )
}

function Entries({
  entries,
  target,
  selected,
}: {
  entries: readonly NoticeEntry[]
  target: React.RefObject<HTMLLIElement | null>
  selected?: number
}) {
  const [attempt, setAttempt] = useState<number>()
  const { copied, failed, copy, reset } = useClipboardCopy()
  return (
    <ol
      aria-label="Recent notices"
      className="relative max-h-96 min-h-0 divide-y divide-border overflow-y-auto overscroll-contain"
    >
      {entries.map(({ id, source, message, tone, time }) => {
        const info = tone === 'info'
        const Icon = info ? Info : TriangleAlert
        return (
          <li
            key={id}
            ref={id === selected ? target : undefined}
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
              <span role="status" className="ml-auto text-muted-foreground">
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
