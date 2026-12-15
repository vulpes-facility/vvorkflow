import { useState } from 'react'
import { Button } from '@/shared/ui'
import { ChoiceButton } from '../command-palette/command-palette'
import { languageChoices, plain } from '../../model/languages'

const control =
  'h-8 min-w-0 rounded-md border border-input bg-editor px-2 text-ui focus-visible:outline-ring'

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
    <>
      <form
        className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2"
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
          placeholder=".ext"
          maxLength={64}
          aria-label="File extension"
          value={suffix}
          onChange={(event) => edit(event.target.value)}
        />
        <ChoiceButton
          label="Associated language"
          className="w-full"
          options={languageChoices}
          value={language}
          choose={pick}
        />
        <Button
          size="sm"
          variant="outline"
          aria-label={
            Object.hasOwn(rules, ext) ? 'Update association' : 'Add association'
          }
          disabled={!valid}
          type="submit"
        >
          {Object.hasOwn(rules, ext) ? 'Update' : 'Add'}
        </Button>
      </form>
      {suffix && !valid && (
        <p role="alert">Enter an extension such as .js or .d.ts.</p>
      )}
      {Object.entries(rules).map(([key, name]) => (
        <div key={key} className="flex items-center gap-3 text-ui">
          <code className="min-w-0 wrap-anywhere">.{key}</code>
          <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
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
    </>
  )
}
