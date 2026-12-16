import { Search, X } from 'lucide-react'
import { useRef } from 'react'
import { IconButton, Input } from '@/shared/ui'

export function SettingsSearch({
  subject,
  value,
  onChange,
  tabFocus,
}: {
  subject: 'settings' | 'hotkeys'
  value: string
  onChange: (value: string) => void
  tabFocus?: boolean
}) {
  const search = useRef<HTMLInputElement>(null)
  const label = 'Search ' + subject
  function clear() {
    onChange('')
    search.current?.focus()
  }
  return (
    <div className="relative flex items-center">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2.5 size-icon text-muted-foreground"
      />
      <Input
        ref={search}
        aria-label={label}
        placeholder={label}
        data-tab-focus={tabFocus ? '' : undefined}
        className="px-8"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            value &&
            !event.nativeEvent.isComposing
          ) {
            event.stopPropagation()
            event.preventDefault()
            clear()
          }
        }}
      />
      {value && (
        <IconButton
          icon={X}
          label={'Clear ' + subject + ' search'}
          className="absolute right-1.5"
          onClick={clear}
        />
      )}
    </div>
  )
}
