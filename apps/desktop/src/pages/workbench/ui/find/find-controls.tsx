import type { ComponentProps } from 'react'
import { cn, type Platform } from '@/shared/lib'
import { Shortcut, Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui'

/** The field of the query of a find bar, in the editor and in a terminal. */
export const findFieldClass =
  'h-6 min-w-0 basis-24 flex-1 rounded-md bg-editor px-2 py-0 text-ui'

interface FindButtonProps extends Omit<
  ComponentProps<'button'>,
  'type' | 'aria-label' | 'aria-pressed' | 'className'
> {
  label: string
  /** A shortcut such as `shift+Enter`, for the tooltip. */
  shortcut?: string
  platform: Platform
  pressed?: boolean
}

/**
 * An icon button of a find bar: 24 by 24 pixels, a name and a tooltip, and a
 * pressed state that has a surface and a border and not only a color.
 */
export function FindButton({
  label,
  shortcut,
  platform,
  pressed,
  children,
  ...props
}: FindButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={pressed}
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md border border-transparent text-chrome-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
              'aria-pressed:border-foreground aria-pressed:bg-selection aria-pressed:text-foreground',
            )}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Shortcut keys={shortcut} platform={platform} />}
      </TooltipContent>
    </Tooltip>
  )
}
