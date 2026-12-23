import {
  ArrowLeft,
  ChevronRight,
  CircleAlert,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/shared/ui'
import { EngineRequestError } from '@/shared/api'
import { cn, errorText } from '@/shared/lib'
import type { Checkout } from '../api/workspace'

export function IconAction({
  label,
  icon: Icon,
  action,
  disabled,
  pressed,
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
}) {
  return (
    <Button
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
      onClick={action}
      disabled={disabled}
    >
      <Icon className="size-5" />
    </Button>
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
}: {
  icon: LucideIcon
  title: string
  detail?: string
  action: () => void
  disabled?: boolean
  changed?: boolean
}) {
  return (
    <Button
      variant="ghost"
      className="h-auto min-h-14 w-full min-w-0 flex-1 justify-start gap-3 rounded-none px-4 py-2 text-start whitespace-normal"
      disabled={disabled}
      onClick={action}
    >
      <Icon aria-hidden className="size-5 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-lg font-medium wrap-anywhere">{title}</span>
        {detail && (
          <span className="text-xs font-normal wrap-anywhere text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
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
