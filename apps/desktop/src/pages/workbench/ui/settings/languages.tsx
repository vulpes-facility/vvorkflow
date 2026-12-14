import { useState } from 'react'
import { Button } from '@/shared/ui'
import { modes, plain } from '../../model/languages'

const control =
  'h-8 min-w-0 rounded-md border border-input bg-editor px-2 text-ui focus-visible:outline-ring'

export function LanguagePicker({
  value,
  choose,
  automatic,
}: {
  value: string
  choose: (value: string) => void
  automatic?: string
}) {
  return (
    <select
      aria-label={automatic ? 'Language mode' : 'Associated language'}
      className={control}
      value={value}
      onChange={(event) => choose(event.target.value)}
    >
      {automatic && <option value="">Automatic ({automatic})</option>}
      {modes.map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  )
}
export function LanguageSettings({
  rules = {},
  save,
}: {
  rules?: Record<string, string>
  save: (rules: Record<string, string>) => void
}) {
  const [suffix, edit] = useState('')
  const [language, pick] = useState(plain)
  const ext = suffix
    .trim()
    .toLowerCase()
    .replace(/^\*?\./, '')
  const valid = /^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*$/.test(ext)
  return (
    <fieldset className="grid gap-2">
      <legend className="font-medium">File associations</legend>
      <p className="text-xs text-muted-foreground">
        Choose a language for an extension. A tab’s manual selection takes
        priority.
      </p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid) {
            save({ ...rules, [ext]: language })
            edit('')
          }
        }}
      >
        <input
          className={control}
          placeholder=".example"
          maxLength={64}
          aria-label="File extension"
          value={suffix}
          onChange={(event) => edit(event.target.value)}
        />
        <LanguagePicker value={language} choose={pick} />
        <Button size="sm" variant="outline" disabled={!valid} type="submit">
          {Object.hasOwn(rules, ext) ? 'Update' : 'Add association'}
        </Button>
      </form>
      {suffix && !valid && (
        <p role="alert">Enter an extension such as .js or .d.ts.</p>
      )}
      {Object.entries(rules).map(([key, name]) => (
        <div key={key} className="flex items-center gap-3 text-ui">
          <code>.{key}</code>
          <span className="flex-1">{name}</span>
          <Button
            size="sm"
            variant="outline"
            aria-label={'Remove .' + key}
            onClick={() => {
              const next = { ...rules }
              delete next[key]
              save(next)
            }}
          >
            Remove
          </Button>
        </div>
      ))}
    </fieldset>
  )
}
