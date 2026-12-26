import { Switch } from '@base-ui/react/switch'

/** The label uses the switch ID and its description uses the same ID with a -hint suffix. */
export function SettingsSwitch({
  id,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    // The button owns the interaction. The extra input is only for forms.
    <div className="shrink-0 justify-self-end [&>input]:hidden">
      <Switch.Root
        nativeButton
        render={<button type="button" />}
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-describedby={id + '-hint'}
        className="flex h-6 w-10 items-center rounded-full border border-input bg-secondary p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed data-checked:justify-end data-checked:border-primary data-checked:bg-primary"
      >
        <Switch.Thumb className="size-3.5 rounded-full bg-muted-foreground data-checked:bg-primary-foreground" />
      </Switch.Root>
    </div>
  )
}
