import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import {
  DEFAULT_SETTINGS,
  type ColorTheme,
  type Settings,
  type SettingsSource,
} from '../../model/settings'

const themes: { value: ColorTheme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * The Settings tab: each setting with its name, its description, and one
 * control. A change applies at once, and the source keeps it.
 */
export function SettingsView({ source }: { source: SettingsSource }) {
  const queryClient = useQueryClient()
  const read = useQuery({ queryKey: ['settings'], queryFn: source.read }).data
  // The controls show a change at once: the cache tells its readers a moment
  // later, and a control would show the old value in between.
  const [changed, setChanged] = useState<Settings>()
  const settings = changed ?? read ?? DEFAULT_SETTINGS
  const [problem, setProblem] = useState<string>()
  const ids = {
    theme: useId(),
    themeHint: useId(),
    reader: useId(),
    readerHint: useId(),
  }

  const change = async (next: Settings) => {
    setProblem(undefined)
    setChanged(next)
    queryClient.setQueryData(['settings'], next)
    try {
      queryClient.setQueryData(['settings'], await source.write(next))
    } catch (thrown) {
      setProblem(thrown instanceof Error ? thrown.message : String(thrown))
      setChanged(undefined)
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-editor text-foreground">
      <div className="grid max-w-(--vv-measure) gap-6 px-8 py-6">
        <h1 className="text-lg font-semibold">Settings</h1>
        <fieldset aria-describedby={ids.themeHint} className="grid gap-2">
          <legend id={ids.theme} className="font-medium">
            Color theme
          </legend>
          <p id={ids.themeHint} className="text-xs text-muted-foreground">
            The colors of the app. System follows the theme of the computer.
          </p>
          <div className="flex flex-wrap gap-4">
            {themes.map(({ value, label }) => (
              <label key={value} className="flex min-h-6 items-center gap-2">
                <input
                  type="radio"
                  name={ids.theme}
                  value={value}
                  checked={settings.colorTheme === value}
                  onChange={() =>
                    void change({ ...settings, colorTheme: value })
                  }
                  className="size-6 shrink-0 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-1">
          <label
            htmlFor={ids.reader}
            className="flex min-h-6 items-center gap-2 font-medium"
          >
            <input
              id={ids.reader}
              type="checkbox"
              checked={settings.terminalScreenReader}
              onChange={(event) =>
                void change({
                  ...settings,
                  terminalScreenReader: event.target.checked,
                })
              }
              aria-describedby={ids.readerHint}
              className="size-6 shrink-0 accent-primary"
            />
            Terminal screen reader mode
          </label>
          <p id={ids.readerHint} className="pl-8 text-xs text-muted-foreground">
            Each terminal keeps its text for screen readers, which makes the
            terminals slower.
          </p>
        </div>
        {problem && (
          <p role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        )}
      </div>
    </div>
  )
}
