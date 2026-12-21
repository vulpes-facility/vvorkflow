import { cn } from '@/shared/lib'

/**
 * A check box: the native control, with a target of 24 by 24 CSS pixels
 * (WCAG 2.2 SC 2.5.8), the accent of the theme and the ring of the focus.
 */
function Checkbox({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn(
        'size-6 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
      {...props}
    />
  )
}

export { Checkbox }
