import { useState } from 'react'
import { Button, ErrorMark, Input } from '@/shared/ui'
import { imeKey } from '@/shared/lib'
export type Range = readonly [min: number, max: number, decimal?: boolean]

export function SettingInput({
  id,
  label,
  value,
  resetValue,
  range,
  placeholder,
  save,
}: {
  id: string
  label: string
  value: string | number | null | undefined
  /** A text setting with an explicit default can keep an empty value. */
  resetValue?: string
  range?: Range
  placeholder: string
  save: (value: string | number | null) => void
}) {
  const [draft, setDraft] = useState<string>()
  const text = draft ?? String(value ?? '')
  const initial = resetValue ?? null
  const current = value ?? null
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
    const empty = initial === null ? null : ''
    const next = !trimmed ? empty : range ? number : trimmed
    setDraft(undefined)
    if (next !== current) save(next)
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
          if (imeKey(event.nativeEvent)) return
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
        disabled={current === initial && draft === undefined}
        onClick={() => {
          setDraft(undefined)
          if (current !== initial) save(initial)
        }}
      >
        Reset
      </Button>
    </div>
  )
}
