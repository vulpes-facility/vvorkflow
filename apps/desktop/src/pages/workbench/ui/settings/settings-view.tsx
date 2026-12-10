import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import {
  DEFAULT_SETTINGS,
  type ColorTheme,
  type ExternalTerminalApp,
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
 *
 * @param profiles The names of the terminal profiles of the engine, for the
 *   setting of the terminal profile.
 * @param defaultProfile The profile that the operating system names as the
 *   shell of the user, which the Default choice starts.
 * @param terminalApps The terminal apps of the computer, for the setting of
 *   the external terminal. Without them, the Settings tab has no such
 *   setting.
 */
export function SettingsView({
  source,
  profiles = [],
  defaultProfile,
  terminalApps,
}: {
  source: SettingsSource
  profiles?: string[]
  defaultProfile?: string
  terminalApps?: ExternalTerminalApp[]
}) {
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
    profile: useId(),
    profileHint: useId(),
    app: useId(),
    appHint: useId(),
  }
  const app = settings.externalTerminal
  const defaultApp = terminalApps?.find((candidate) => candidate.default)
  const missingApp =
    app !== null && !terminalApps?.some((candidate) => candidate.id === app)
  const profile = settings.terminalProfile
  // A kept profile that this engine does not have stays visible, so that the
  // control shows the setting, and a new terminal starts the default profile.
  const missing = profile !== null && !profiles.includes(profile)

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
        <div className="grid gap-1">
          <label htmlFor={ids.profile} className="font-medium">
            Terminal profile
          </label>
          <p id={ids.profileHint} className="text-xs text-muted-foreground">
            The shell of a new terminal. Default is the shell that the operating
            system names for the user.
          </p>
          <select
            id={ids.profile}
            value={profile ?? ''}
            onChange={(event) =>
              void change({
                ...settings,
                terminalProfile: event.target.value || null,
              })
            }
            aria-describedby={ids.profileHint}
            className="h-8 w-full max-w-xs min-w-0 rounded-md border border-input bg-transparent px-2.5 text-ui text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="">
              {defaultProfile ? `Default (${defaultProfile})` : 'Default'}
            </option>
            {profiles.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            {missing && (
              <option
                value={profile}
              >{`${profile} (not on this engine)`}</option>
            )}
          </select>
        </div>
        {terminalApps && (
          <div className="grid gap-1">
            <label htmlFor={ids.app} className="font-medium">
              External terminal
            </label>
            <p id={ids.appHint} className="text-xs text-muted-foreground">
              The app that Open in external terminal uses. Default is the
              terminal app that the operating system names.
            </p>
            <select
              id={ids.app}
              value={app ?? ''}
              onChange={(event) =>
                void change({
                  ...settings,
                  externalTerminal: event.target.value || null,
                })
              }
              aria-describedby={ids.appHint}
              className="h-8 w-full max-w-xs min-w-0 rounded-md border border-input bg-transparent px-2.5 text-ui text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">
                {defaultApp ? `Default (${defaultApp.name})` : 'Default'}
              </option>
              {terminalApps.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
              {missingApp && (
                <option value={app}>{`${app} (not on this computer)`}</option>
              )}
            </select>
          </div>
        )}
        {problem && (
          <p role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        )}
      </div>
    </div>
  )
}
