import { useState } from 'react'
import { Button, ErrorMark, Input } from '@/shared/ui'
export type Range = readonly [min: number, max: number, decimal?: boolean]

export function SettingInput({
  id,
  label,
  value,
  range,
  placeholder,
  save,
}: {
  id: string
  label: string
  value: string | number | null | undefined
  range?: Range
  placeholder: string
  save: (value: string | number | null) => void
}) {
  const [draft, setDraft] = useState<string>()
  const text = draft ?? String(value ?? '')
  const trimmed = text.trim()
  const number = Number(trimmed)
  const error = range
    ? trimmed &&
      (!(number >= range[0] && number <= range[1]) ||
        (!range[2] && !Number.isInteger(number)))
      ? 'Enter ' +
        (range[2] ? 'a number' : 'a whole number') +
        ' from ' +
        range[0] +
        ' to ' +
        range[1] +
        '.'
      : undefined
    : [...trimmed].length > 256
      ? 'Use at most 256 characters.'
      : undefined
  function commit() {
    if (draft === undefined || error) return
    const next = !trimmed ? null : range ? number : trimmed
    setDraft(undefined)
    if (next !== (value ?? null)) save(next)
  }
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        id={id}
        className="min-w-0 flex-1"
        value={text}
        aria-describedby={error ? id + '-hint ' + id + '-error' : id + '-hint'}
        placeholder={placeholder}
        inputMode={range ? (range[2] ? 'decimal' : 'numeric') : 'text'}
        aria-invalid={!!error}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => {
          if (
            event.relatedTarget !==
            event.currentTarget.parentElement?.querySelector('[data-reset]')
          )
            commit()
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape' && draft !== undefined) {
            event.preventDefault()
            setDraft(undefined)
          }
        }}
      />
      {error && (
        <ErrorMark
          label={label + ' error'}
          message={error}
          messageId={id + '-error'}
        />
      )}
      <Button
        data-reset
        type="button"
        variant="outline"
        aria-label={'Reset ' + label}
        disabled={value == null && draft === undefined}
        onClick={() => {
          setDraft(undefined)
          if (value != null) save(null)
        }}
      >
        Reset
      </Button>
    </div>
  )
}
