import {
  Info,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/shared/lib'
import {
  IconButton,
  Popover,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/shared/ui'
import type { Notice, NoticeHistory } from '../../model/notices'
import { Notifications } from './notifications'

/** One item of the status bar. */
export interface StatusItem {
  id: string
  label: string
  icon?: LucideIcon
  /**
   * A longer text, in the tooltip and for assistive technology. The visible
   * label stays at the start of the accessible name.
   */
  description?: string
  onClick?: () => void
}

/** The notice that the status bar shows; its level only orders the notices. */
export type StatusNotice = Omit<Notice, 'level'>

interface StatusBarProps {
  history: NoticeHistory
  start?: StatusItem[]
  end?: StatusItem[]
  notice?: StatusNotice
  /** Keep Cancel reachable while a notice about unsaved edits takes priority. */
  transfer?: StatusNotice
}

/**
 * The bar under the editor area, with short facts about the workspace and
 * the current notice. A notice never changes the layout: it takes only the
 * free space of the bar (docs/conventions/design.md, "Notices").
 */
export function StatusBar({
  start = [],
  end = [],
  notice,
  history,
  transfer,
}: StatusBarProps) {
  const bar = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)
  const [selected, select] = useState<number>()
  const [seen, markSeen] = useState(0)
  function change(show: boolean, trigger?: Element) {
    if (show) {
      // Work that runs has no entry in the list.
      select(
        notice && !notice.busy && trigger?.closest('[data-notice]')
          ? history.current(notice).id
          : undefined,
      )
    }
    // Include notices that arrived while the list was open.
    markSeen(history.read()[0]?.id ?? 0)
    setOpen(show)
  }
  // A notice with too little room covers the items before it: hide each of
  // them whole after each change of the items, the notice or the width.
  useLayoutEffect(() => {
    const footer = bar.current
    if (!footer) return
    const observer = new ResizeObserver(() => hideCovered(footer))
    observer.observe(footer)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (bar.current) hideCovered(bar.current)
  })
  return (
    <Popover
      open={open}
      onOpenChange={(show, details) => change(show, details.trigger)}
    >
      <footer
        ref={bar}
        aria-label="Status"
        data-region="status-bar"
        // The top hairline is drawn over the items, so that they keep the full 24 px height.
        className="relative flex min-h-statusbar shrink-0 flex-wrap items-stretch justify-between bg-chrome px-1 text-xs text-chrome-foreground before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-px before:bg-hairline"
      >
        {/* In a narrow window the items wrap to more rows, so that no label is cut (WCAG 2.2 SC 1.4.10). */}
        <div className="flex min-w-0 flex-1 flex-wrap items-stretch">
          {start.map(renderItem)}
          <NoticeSlot notice={notice} transfer={transfer} />
        </div>
        <div className="flex min-w-0 flex-wrap items-stretch">
          {end.map(renderItem)}
          <Notifications
            history={history}
            selected={selected}
            seen={seen}
            open={open}
            close={() => change(false)}
          />
        </div>
      </footer>
    </Popover>
  )
}

function renderItem(item: StatusItem) {
  const Icon = item.icon
  const content = (
    <>
      {Icon && <Icon className="size-icon-sm" strokeWidth={1.75} aria-hidden />}
      <span className="truncate whitespace-nowrap">{item.label}</span>
      {/* The description is in the tooltip for the pointer, and here for assistive technology. */}
      {item.description && (
        <span className="sr-only">: {item.description}</span>
      )}
    </>
  )
  const className =
    'flex h-statusbar max-w-full min-w-6 shrink-0 items-center gap-1.5 px-2'
  if (item.onClick) {
    return (
      <button
        key={item.id}
        data-status-item
        type="button"
        title={item.description}
        onClick={item.onClick}
        className={cn(
          className,
          'outline-none hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
        )}
      >
        {content}
      </button>
    )
  }
  return (
    <span
      key={item.id}
      data-status-item
      title={item.description}
      className={className}
    >
      {content}
    </span>
  )
}

/**
 * Hides each item under the notice whole, so that no label shows cut. The
 * hidden items keep their place, so the layout stays, and they leave the
 * focus order and the accessibility tree until the notice goes.
 */
function hideCovered(footer: HTMLElement) {
  const notice = footer.querySelector('[data-notice]')?.getBoundingClientRect()
  for (const item of footer.querySelectorAll<HTMLElement>(
    '[data-status-item]',
  )) {
    const box = item.getBoundingClientRect()
    const covered =
      !!notice &&
      box.right > notice.left + 0.5 &&
      box.left < notice.right - 0.5 &&
      box.bottom > notice.top + 0.5 &&
      box.top < notice.bottom - 0.5
    item.style.visibility = covered ? 'hidden' : ''
  }
}

/**
 * The free space after the last item of the start, on its row. Its size
 * never counts in the layout of the bar, so a notice never adds a row. With
 * too little space, the notice covers the items before it on its row, so
 * that its icon and actions stay whole, and those items hide. The live
 * regions stay in the page, so that a screen reader reads each new notice.
 */
function NoticeSlot({
  notice,
  transfer,
}: {
  notice?: StatusNotice
  transfer?: StatusNotice
}) {
  const info = notice?.tone === 'info'
  const Icon = notice?.busy ? LoaderCircle : info ? Info : TriangleAlert
  return (
    <div
      data-slot="status-notice"
      className="flex min-w-0 grow basis-0 justify-end contain-inline-size"
    >
      <p role="alert" className="sr-only">
        {notice && !info ? notice.message : ''}
      </p>
      <p role="status" className="sr-only">
        {notice && info
          ? (notice.announcement ?? notice.message)
          : transfer?.announcement}
      </p>
      {notice && (
        // The text takes 24 px at least and its own width at most; the
        // smallest notice is the icon and the actions.
        <div
          data-notice
          className="relative grid h-statusbar w-full min-w-min shrink-0 grid-cols-[minmax(--spacing(6),max-content)_auto] items-center justify-start bg-chrome"
        >
          {/* The icon and the text are one button, also when the text has no room: its name and its tooltip, on hover and on keyboard focus, have all of the text. */}
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  className={cn(
                    'flex h-statusbar min-w-0 items-center gap-1.5 px-1 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
                    info ? 'text-chrome-foreground' : 'text-destructive',
                  )}
                />
              }
            >
              <Icon
                className={cn(
                  'size-icon-sm shrink-0',
                  // An indeterminate progress mark, which stays still when
                  // the user asks for less motion.
                  notice.busy && 'motion-safe:animate-spin',
                )}
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="truncate whitespace-nowrap">
                {notice.message}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" align="start" className="wrap-anywhere">
              {notice.message}
            </TooltipContent>
          </Tooltip>
          <div className="flex items-center">
            {transfer?.action && (
              <IconButton
                icon={X}
                label={`Cancel transfer · ${transfer.message}`}
                onClick={(event) => transfer.action?.run(event.currentTarget)}
              />
            )}
            {notice.action && (
              <button
                type="button"
                onClick={(event) => notice.action?.run(event.currentTarget)}
                className="flex h-statusbar min-w-6 shrink-0 items-center px-2 whitespace-nowrap outline-none hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {notice.action.label}
              </button>
            )}
            {notice.retry && (
              <IconButton
                icon={RefreshCw}
                label="Retry"
                onClick={notice.retry}
              />
            )}
            {notice.dismiss && (
              <IconButton icon={X} label="Dismiss" onClick={notice.dismiss} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
