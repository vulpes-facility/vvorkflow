import { commandKey } from '../../model/command-input'
import { useState } from 'react'
import { formatShortcut, type Platform } from '@/shared/lib'
import { Button } from '@/shared/ui'
import { bindings, chord, conflict, type Bindings } from '../../model/shortcuts'

export function KeyboardSettings({
  platform,
  changes = {},
  save,
}: {
  platform: Platform
  changes?: Bindings
  save: (next: Bindings) => void
}) {
  const [id, select] = useState('markdown-preview')
  const [problem, report] = useState('')
  const key = changes[id] ?? bindings[id]?.key
  const label = key ? formatShortcut(key, platform) : 'Unassigned'
  return (
    <fieldset className="grid gap-2">
      <legend className="font-medium">Keyboard shortcuts</legend>
      <p className="text-xs text-muted-foreground">
        Choose a command, focus the shortcut field and press a combination with
        Ctrl{platform === 'macos' ? ' or Command' : ''}. Changes apply
        immediately.
      </p>
      <select
        aria-label="Command"
        className="h-8 max-w-full rounded-md border border-input bg-editor px-2 text-ui focus-visible:outline-ring"
        value={id}
        onChange={(event) => {
          select(event.target.value)
          report('')
        }}
      >
        {Object.entries(bindings).map(([code, item]) => (
          <option value={code} key={code}>
            {item.name}
          </option>
        ))}
      </select>
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="Keyboard shortcut"
          readOnly
          data-record-key
          value={label}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-editor px-2 font-mono text-ui focus-visible:outline-ring"
          onKeyDown={(event) => {
            if (event.key === 'Tab' || event.key === 'Escape') return
            const available = commandKey(event.nativeEvent)
            event.stopPropagation()
            event.preventDefault()
            if (
              !available ||
              ['Control', 'Alt', 'Meta', 'Shift'].includes(event.key)
            )
              return
            const next = chord(event, platform)
            if (!next) {
              report('Use Ctrl or Command with a letter, number or comma.')
              return
            }
            const other = conflict(id, next, changes, platform)
            if (other) {
              report('This shortcut is reserved for ' + other + '.')
              return
            }
            report('')
            save({ ...changes, [id]: next })
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={changes[id] === undefined}
          onClick={() => {
            const next = { ...changes }
            delete next[id]
            save(next)
            report('')
          }}
        >
          Reset shortcut
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </fieldset>
  )
}
