import {
  ALargeSmall,
  ArrowLeft,
  Check,
  ChevronRight,
  CircleAlert,
  EllipsisVertical,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import {
  GitStatusMark,
  gitStatusLabel,
  gitStatusTint,
  type GitStatus,
} from '@/shared/git'
import { FileTypeIcon } from '@/shared/file-icon'
import { Button } from '@/shared/ui'
import { EngineRequestError } from '@/shared/api'
import { cn, errorText } from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'
import { useBackLayer } from '../model/back'
import type { Checkout } from '../model/ports'

export function IconAction({
  label,
  icon: Icon,
  action,
  disabled,
  pressed,
  keepFocus,
  ref,
}: {
  label: string
  icon: LucideIcon
  action: () => void
  disabled?: boolean
  /**
   * For a toggle: true draws the button with an outline, as the toggles of
   * the desktop, so that the state is not only a color, and sets
   * `aria-pressed`.
   */
  pressed?: boolean
  /**
   * True keeps the focus where it is on a press of a pointer, such as in a
   * terminal, so that the soft keyboard stays open. Tab still reaches it.
   */
  keepFocus?: boolean
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        'size-12',
        pressed && 'bg-selection text-foreground ring-1 ring-input ring-inset',
      )}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onPointerDown={keepFocus ? (e) => e.preventDefault() : undefined}
      onClick={action}
      disabled={disabled}
    >
      <Icon className="size-5" />
    </Button>
  )
}

/**
 * Shows or hides the zoom controls of a view in its bar at the bottom. A
 * press of a pointer keeps the focus in the view.
 */
export function TextSizeAction({
  shown,
  toggle,
  ref,
}: {
  shown: boolean
  toggle: () => void
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <IconAction
      ref={ref}
      label="Text size"
      icon={ALargeSmall}
      action={toggle}
      pressed={shown}
      keepFocus
    />
  )
}

/**
 * The actions of a view that do not fit its top bar, in a list under
 * **More options**, over the view. A press of a pointer keeps the focus in
 * the view, so that the soft keyboard stays open; Tab reaches the list after
 * the button. A press outside, Escape, Back and a focus that leaves it close
 * it.
 */
export function MoreOptions({
  ref,
  children,
}: {
  ref?: RefObject<HTMLButtonElement | null>
  /** The actions; an action that runs closes the list. */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const own = useRef<HTMLButtonElement>(null)
  const trigger = ref ?? own
  const box = useRef<HTMLSpanElement>(null)
  const list = useId()
  function close() {
    // The focus goes back to the button, not to the page.
    if (box.current?.contains(document.activeElement)) trigger.current?.focus()
    setOpen(false)
  }
  useBackLayer(open ? close : undefined)
  useEffect(() => {
    if (!open) return
    const outside = new AbortController()
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!box.current?.contains(event.target as Node)) setOpen(false)
      },
      { capture: true, signal: outside.signal },
    )
    return () => outside.abort()
  }, [open])
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape from the menu or its button bubbles here.
    <span
      ref={box}
      className="relative"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          close()
        }
      }}
      onBlur={(event) => {
        if (open && !box.current?.contains(event.relatedTarget as Node | null))
          setOpen(false)
      }}
    >
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          'size-12',
          open && 'bg-selection text-foreground ring-1 ring-input ring-inset',
        )}
        title="More options"
        aria-label="More options"
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        <EllipsisVertical className="size-5" />
      </Button>
      {open && (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- The menu closes after a click on one of its buttons, which take their own keys.
        <div
          id={list}
          role="group"
          aria-label="More options"
          className="absolute top-full right-0 z-20 mt-1 grid min-w-48 overflow-hidden rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-overlay"
          onClick={close}
        >
          {children}
        </div>
      )}
    </span>
  )
}

/** An action in the list of More options, which keeps the focus in the view. */
export function MoreAction({
  label,
  icon: Icon,
  pressed,
  disabled,
  action,
}: {
  label: string
  icon: LucideIcon
  /**
   * For a toggle, its state: `aria-pressed`, and when on, the color of a
   * selection and a check mark, so that the state is not only a color.
   */
  pressed?: boolean
  disabled?: boolean
  action: () => void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        'h-12 justify-start gap-3 rounded-none px-4 text-lg',
        pressed && 'bg-selection text-foreground',
      )}
      aria-pressed={pressed}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onClick={action}
    >
      <Icon className="size-5" />
      {label}
      {pressed && <Check className="ml-auto size-5" aria-hidden />}
    </Button>
  )
}

/** The bar at the bottom of a view, above the soft keyboard. */
export const bottomBar =
  'flex shrink-0 overflow-x-auto border-t border-hairline bg-chrome'

/**
 * A button of the bar at the bottom of a view. A press keeps the focus where
 * it is, such as in a terminal or an editor, so that the soft keyboard stays
 * open.
 */
export function BarButton({
  label,
  disabled,
  onPress,
  children,
}: {
  label: string
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      className="h-12 min-w-12 flex-1 rounded-none px-2 font-mono"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {children}
    </Button>
  )
}

/**
 * The zoom controls of a view (docs/architecture/android.md, "Text size"):
 * Zoom out, the font size, which resets the zoom, and Zoom in.
 */
export function ZoomBar({
  fontSize,
  zoom,
  opener,
}: {
  fontSize: number
  zoom: (step: ZoomStep) => void
  /** The control that shows the bar, which takes the focus when it closes. */
  opener: RefObject<HTMLElement | null>
}) {
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const shown = bar.current
    const control = opener.current
    return () => {
      if (shown?.contains(document.activeElement)) control?.focus()
    }
  }, [opener])
  return (
    <div ref={bar} role="group" aria-label="Text size" className={bottomBar}>
      <BarButton label="Zoom out" onPress={() => zoom(-1)}>
        <ZoomOut className="size-5" />
      </BarButton>
      <BarButton label={`Reset zoom, ${fontSize}px`} onPress={() => zoom(0)}>
        <span aria-live="polite">{fontSize}px</span>
      </BarButton>
      <BarButton label="Zoom in" onPress={() => zoom(1)}>
        <ZoomIn className="size-5" />
      </BarButton>
    </div>
  )
}

export function TopBar({
  back,
  title,
  detail,
  children,
}: {
  back?: () => void
  title: string
  detail?: string
  children?: ReactNode
}) {
  return (
    <header className="flex min-h-16 shrink-0 items-center gap-1 border-b border-hairline bg-chrome px-2">
      {back && <IconAction label="Back" icon={ArrowLeft} action={back} />}
      <div className="min-w-0 flex-1 px-2">
        <h1 className="truncate text-lg font-semibold" title={title}>
          {title}
        </h1>
        {detail && (
          <p
            dir="auto"
            className="truncate text-xs text-muted-foreground"
            title={detail}
          >
            {detail}
          </p>
        )}
      </div>
      {children}
    </header>
  )
}

export function Row({
  icon: Icon,
  title,
  detail,
  action,
  disabled,
  changed,
  current,
  status,
  folder = false,
}: {
  /** The icon, or the name of a file, which shows the icon of its type. */
  icon: LucideIcon | { file: string }
  title: string
  detail?: string
  action: () => void
  disabled?: boolean
  changed?: boolean
  /** The detail beside this list shows this entry. */
  current?: boolean
  /** The git status, with the mark and the color of the desktop Explorer. */
  status?: GitStatus
  /** The row is a folder: its status is the status of the files in it. */
  folder?: boolean
}) {
  const tint = status && gitStatusTint[status]
  // `relative` keeps the label for screen readers in the box of the row, so
  // a row at the end of a scroll area does not make the page scroll.
  return (
    <Button
      variant="ghost"
      className="relative h-auto min-h-14 w-full min-w-0 flex-1 justify-start gap-3 rounded-none px-4 py-2 text-start whitespace-normal focus-visible:ring-inset aria-[current=true]:bg-selection"
      data-entry=""
      aria-current={current || undefined}
      title={detail ? `${title} · ${detail}` : title}
      disabled={disabled}
      onClick={action}
    >
      {'file' in Icon ? (
        <FileTypeIcon name={Icon.file} className="size-5" />
      ) : (
        <Icon aria-hidden className="size-5 text-muted-foreground" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            'text-lg font-medium wrap-anywhere',
            tint,
            status === 'ignored' && 'italic',
          )}
        >
          {title}
        </span>
        {detail && (
          <span className="text-xs font-normal wrap-anywhere text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      {status && (
        <>
          <GitStatusMark status={status} className={tint} />
          <span className="sr-only">, {gitStatusLabel(status, folder)}</span>
        </>
      )}
      {changed && <span className="text-xs text-muted-foreground">Draft</span>}
      <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
    </Button>
  )
}
export function Section({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <section className="pb-4">
      <h2 className="px-4 pt-5 pb-2 text-sm font-semibold text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  )
}
function message(error: unknown) {
  if (error instanceof EngineRequestError && error.code === 'permissionDenied')
    return 'Access denied. Check this device’s permissions in Settings → Engine on the PC.'
  return errorText(error)
}
export function Failure({
  error,
  retry,
}: {
  error: unknown
  retry?: () => void
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 px-4 py-3 text-sm text-destructive"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="wrap-anywhere select-text">{message(error)}</p>
        {retry && (
          <Button variant="outline" className="mt-2 h-12 px-5" onClick={retry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  )
}
export function Note({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
      {children}
    </p>
  )
}

/**
 * The worktree that a view of the workspace limits its list to, or all of
 * them: one control of one height for any number of worktrees. Android
 * shows its choices in a dialog of the system.
 */
export function WorktreeSelect({
  trees,
  value,
  choose,
}: {
  trees: Checkout[]
  value: string | undefined
  choose: (worktree: string | undefined) => void
}) {
  return (
    <label className="flex shrink-0 items-center gap-3 border-b border-hairline px-3 py-2 text-sm font-medium">
      Worktree
      <select
        value={value ?? ''}
        onChange={(event) => choose(event.target.value || undefined)}
        className="h-12 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base text-foreground"
      >
        <option value="">All worktrees</option>
        {trees.map((tree) => (
          <option key={tree.worktree} value={tree.worktree}>
            {[tree.name, tree.branch].filter(Boolean).join(' · ')}
          </option>
        ))}
      </select>
    </label>
  )
}
