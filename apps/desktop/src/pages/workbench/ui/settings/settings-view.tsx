import type { Platform } from '@/shared/lib'
import { LanguageSettings } from './languages'
import { KeyboardSettings } from './keyboard-settings'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import {
  DEFAULT_SETTINGS,
  type ColorTheme,
  type ExternalTerminalApp,
  type Settings,
  type SettingsLayer,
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
 * @param layers The layers of the terminal profile under the app: the
 *   current workspace and its projects, each with its own control.
 */
export function SettingsView({
  platform,
  source,
  profiles = [],
  defaultProfile,
  terminalApps,
  layers = [],
}: {
  platform: Platform
  source: SettingsSource
  profiles?: string[]
  defaultProfile?: string
  terminalApps?: ExternalTerminalApp[]
  layers?: SettingsLayer[]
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

  const changeLayer = async (layer: SettingsLayer, next: string | null) => {
    setProblem(undefined)
    try {
      await layer.setTerminalProfile(next)
    } catch (thrown) {
      setProblem(thrown instanceof Error ? thrown.message : String(thrown))
    }
  }
  const profileSelect = (
    id: string,
    value: string | null,
    unset: string,
    onChange: (next: string | null) => void,
    describedBy?: string,
  ) => (
    <select
      id={id}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
      aria-describedby={describedBy}
      className="h-8 w-full max-w-xs min-w-0 rounded-md border border-input bg-transparent px-2.5 text-ui text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
    >
      <option value="">{unset}</option>
      {profiles.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
      {value !== null && !profiles.includes(value) && (
        // A kept profile that this engine does not have stays visible, so
        // that the control shows the setting.
        <option value={value}>{`${value} (not on this engine)`}</option>
      )}
    </select>
  )
  const defaultLabel = defaultProfile
    ? `Default (${defaultProfile})`
    : 'Default'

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
                  data-tab-focus={
                    settings.colorTheme === value ? '' : undefined
                  }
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
        {layers.length === 0 ? (
          <div className="grid gap-1">
            <label htmlFor={ids.profile} className="font-medium">
              Terminal profile
            </label>
            <p id={ids.profileHint} className="text-xs text-muted-foreground">
              The shell of a new terminal. Default is the shell that the
              operating system names for the user.
            </p>
            {profileSelect(
              ids.profile,
              profile,
              defaultLabel,
              (next) => void change({ ...settings, terminalProfile: next }),
              ids.profileHint,
            )}
          </div>
        ) : (
          <fieldset aria-describedby={ids.profileHint} className="grid gap-2">
            <legend className="font-medium">Terminal profile</legend>
            <p id={ids.profileHint} className="text-xs text-muted-foreground">
              The shell of a new terminal. A project takes the place of the
              workspace, and the workspace of the app. Default is the shell that
              the operating system names for the user.
            </p>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
              <label htmlFor={ids.profile} className="text-ui">
                App
              </label>
              {profileSelect(
                ids.profile,
                profile,
                defaultLabel,
                (next) => void change({ ...settings, terminalProfile: next }),
              )}
              {layers.map((layer) => (
                <LayerRow
                  key={layer.id}
                  layer={layer}
                  control={(id) =>
                    profileSelect(
                      id,
                      layer.terminalProfile,
                      'Not set',
                      (next) => void changeLayer(layer, next),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
        )}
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
        <LanguageSettings
          rules={settings.associations}
          save={(associations) => void change({ ...settings, associations })}
        />
        <KeyboardSettings
          platform={platform}
          changes={settings.hotkeys}
          save={(hotkeys) => void change({ ...settings, hotkeys })}
        />
        {problem && (
          <p role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        )}
      </div>
    </div>
  )
}

/** The label and the control of a layer of the terminal profile. */
function LayerRow({
  layer,
  control,
}: {
  layer: SettingsLayer
  control: (id: string) => React.ReactNode
}) {
  const id = useId()
  return (
    <>
      <label htmlFor={id} className="text-ui">
        {layer.label}
      </label>
      {control(id)}
    </>
  )
}
