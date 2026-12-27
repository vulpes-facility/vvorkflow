import { Switch } from '@base-ui/react/switch'
import { cn } from '@/shared/lib'

/** The label uses the switch ID and its description uses the same ID with a -hint suffix. */
export function SettingsSwitch({
  id,
  checked,
  disabled,
  touch,
  onCheckedChange,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  /** Keep the same track inside a larger touch target. */
  touch?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    // The button owns the interaction. The extra input is only for forms.
    <div className="shrink-0 justify-self-end [&>input]:hidden">
      <Switch.Root
        nativeButton
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- The label of the setting names the switch by its id.
        render={<button type="button" />}
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-describedby={id + '-hint'}
        className={cn(
          'flex items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed',
          touch && 'size-12',
        )}
      >
        <span
          className={cn(
            'flex h-6 w-10 items-center rounded-full border border-input bg-secondary p-1',
            checked && 'justify-end border-primary bg-primary',
          )}
        >
          <Switch.Thumb className="size-3.5 rounded-full bg-muted-foreground data-checked:bg-primary-foreground" />
        </span>
      </Switch.Root>
    </div>
  )
}
