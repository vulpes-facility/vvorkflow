import { RotateCcw } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { formatShortcut, type Platform } from '@/shared/lib'
import { ErrorMark, IconButton, Input } from '@/shared/ui'
import { commandKey } from '../../model/command-input'
import {
  assignable,
  bindings,
  chord,
  conflict,
  keysOf,
  recordable,
  type Bindings,
} from '../../model/shortcuts'
import { SettingsSearch } from './settings-search'

// The commands that take a key from the user, with the names of the one
// table of the commands.
const commands = Object.entries(assignable)
  .map(([id, { name }]): [string, string] => [id, name])
  .sort(([, a], [, b]) => a.localeCompare(b))
const names = Object.fromEntries(commands)

/** The keys of a command as the platform shows them, one after another. */
const shown = (keys: readonly string[], platform: Platform) =>
  keys.map((key) => formatShortcut(key, platform)).join(', ')

interface HotkeyProps {
  platform: Platform
  changes: Bindings
  save: (next: Bindings) => void
}

export function HotkeySettings({ platform, changes, save }: HotkeyProps) {
  const [query, setQuery] = useState('')
  // A change to the key that matched the search must not remove the focused row.
  const [edited, setEdited] = useState('')
  const words = query
    .trim()
    .toLowerCase()
    .replace(/\s*\+\s*/g, '+')
    .replace(/\bcommand(?=\+)/g, 'cmd')
    .split(/\s+/)
  const modifier = platform === 'macos' ? 'cmd' : 'ctrl'
  const rows = commands.filter(([id, name]) => {
    if (id === edited) return true
    const keys = keysOf(id, platform, changes)
    const text = [
      name,
      keys.length ? shown(keys, platform) : 'Unassigned',
      // `Plus` is the key `+`, so `cmd+shift+p` does not find `cmd+shift+Plus`.
      ...keys.map((key) =>
        key
          .replace(/(^| )(mod|cmd)(?=\+)/g, '$1' + modifier)
          .replace(/Plus$/, '+'),
      ),
    ]
      .join(' ')
      .toLowerCase()
    return words.every((word) => text.includes(word))
  })

  return (
    <>
      <SettingsSearch
        subject="hotkeys"
        value={query}
        onChange={(value) => {
          setQuery(value)
          setEdited('')
        }}
      />
      <table
        aria-label="Hotkeys"
        className="mt-4 w-full table-fixed text-left text-ui"
      >
        <thead className="bg-secondary text-muted-foreground">
          <tr>
            <th
              scope="col"
              className="rounded-l-md px-2 py-2 font-medium @sm/content:px-3"
            >
              Command
            </th>
            <th
              scope="col"
              className="w-34 rounded-r-md px-1 py-2 font-medium @xs/content:w-48 @sm/content:w-64"
            >
              Hotkey
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {rows.map(([id]) => (
            <HotkeyRow
              key={id}
              id={id}
              platform={platform}
              changes={changes}
              save={(next) => {
                setEdited(id)
                save(next)
              }}
            />
          ))}
          {!rows.length && (
            <tr>
              <td
                colSpan={2}
                className="py-6 text-center text-muted-foreground"
              >
                <span role="status">No matching hotkeys.</span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  )
}

function HotkeyRow({
  id,
  platform,
  changes,
  save,
}: HotkeyProps & { id: string }) {
  const field = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const [problem, report] = useState('')
  const name = names[id]
  // The field shows the first key, and the other keys of the command show
  // under it.
  const [key, ...more] = keysOf(id, platform, changes)
  const defaults = shown(keysOf(id, platform), platform)
  const described = [
    problem && fieldId + '-error',
    more.length && fieldId + '-more',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <tr className="focus-within:bg-hover hover:bg-hover">
      <th
        scope="row"
        className="px-2 py-2 font-normal wrap-anywhere @sm/content:px-3"
      >
        <label htmlFor={fieldId} className="block min-h-6 content-center">
          {name}
        </label>
      </th>
      <td className="px-1 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <Input
            ref={field}
            id={fieldId}
            aria-label={'Hotkey for ' + name}
            aria-invalid={!!problem}
            aria-describedby={described || undefined}
            readOnly
            data-record-key
            value={key ? formatShortcut(key, platform) : ''}
            placeholder="Unassigned"
            className="max-w-44 flex-1 basis-36 bg-editor px-1 font-mono text-xs placeholder:font-sans @xs/content:px-2 @sm/content:text-ui"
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
              const next = chord(event.nativeEvent, platform)
              const editor = bindings[id]?.editor === true
              if (!next || !recordable(next, editor)) {
                report(
                  `Use ${
                    platform === 'macos'
                      ? editor
                        ? 'Ctrl, Command or Option'
                        : 'Ctrl or Command'
                      : editor
                        ? 'Ctrl or Alt'
                        : 'Ctrl'
                  } with a letter, number or comma.`,
                )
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
          {problem && (
            <ErrorMark
              label={'Hotkey error for ' + name}
              message={problem}
              messageId={fieldId + '-error'}
            />
          )}
          {changes[id] !== undefined && (
            <IconButton
              icon={RotateCcw}
              label={'Reset hotkey for ' + name}
              keys={defaults || undefined}
              onClick={() => {
                field.current?.focus()
                const next = { ...changes }
                delete next[id]
                report('')
                save(next)
              }}
            />
          )}
          {more.length > 0 && (
            <span
              id={fieldId + '-more'}
              className="basis-full px-1 text-xs text-muted-foreground @xs/content:px-2"
            >
              {'Also ' + shown(more, platform)}
            </span>
          )}
        </div>
      </td>
    </tr>
  )
}
