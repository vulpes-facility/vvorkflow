import { displayPath } from '../../model/display-path'
import { Switch } from '@base-ui/react/switch'
import { Check } from 'lucide-react'
import { SettingsBrowser } from './settings-browser'
import { Button } from '@/shared/ui'
import { ChoiceButton } from '../command-palette/command-palette'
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

/** The system option shows the same editor in both color schemes. */
function ThemePreview({ theme }: { theme: ColorTheme }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none relative block aspect-video w-full overflow-hidden rounded-md border border-input group-has-checked:border-indicator group-has-checked:ring-1 group-has-checked:ring-indicator"
    >
      {(['light', 'dark'] as const).map((mode) =>
        theme === 'system' || theme === mode ? (
          <svg
            key={mode}
            viewBox="0 0 160 90"
            preserveAspectRatio="none"
            className={
              mode === 'light'
                ? 'theme-preview-light absolute inset-0 size-full'
                : 'dark absolute inset-0 size-full'
            }
            style={
              theme === 'system' && mode === 'dark'
                ? { clipPath: 'inset(0 0 0 50%)' }
                : undefined
            }
          >
            <path className="fill-editor" d="M0 0h160v90H0z" />
            <path className="fill-sidebar" d="M0 0h40v90H0z" />
            <path className="fill-secondary" d="M0 0h160v18H80V5H40v13H0z" />
            <path className="stroke-indicator" strokeWidth="2" d="M40 5h40" />
            <g strokeLinecap="round" strokeWidth="3">
              <path className="stroke-indicator" d="M54 39h54" />
              <path className="stroke-input" d="M62 49h68M62 59h42M54 69h20" />
            </g>
          </svg>
        ) : null,
      )}
    </span>
  )
}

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
  onManageEngines,
  profiles = [],
  defaultProfile,
  terminalApps,
  layers = [],
}: {
  platform: Platform
  source: SettingsSource
  onManageEngines?: () => void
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
  const themeId = useId()
  const profileId = useId()
  const appId = useId()
  const readerId = useId()
  const idleId = useId()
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
    label: string,
    value: string | null,
    unset: string,
    onChange: (next: string | null) => void,
    describedBy?: string,
  ) => (
    <ChoiceButton
      label={label}
      id={id}
      value={value ?? ''}
      choose={(next) => onChange(next || null)}
      describedBy={describedBy}
      className="w-full"
      options={[
        { id: '', name: unset },
        ...profiles.map((name) => ({ id: name, name })),
        ...(value !== null && !profiles.includes(value)
          ? [{ id: value, name: value + ' (not on this engine)' }]
          : []),
      ]}
    />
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
      setChanged(undefined)
      if (
        next.worktreeRoot !== settings.worktreeRoot ||
        next.approvedWorktrees !== settings.approvedWorktrees
      ) {
        await queryClient.invalidateQueries({ queryKey: ['engine', 'open'] })
      }
    } catch (thrown) {
      setProblem(thrown instanceof Error ? thrown.message : String(thrown))
      setChanged(undefined)
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
    }
  }

  function toggle(
    id: string,
    key: 'terminalScreenReader' | 'stopEngineWhenIdle',
  ) {
    return (
      // The button owns the interaction. The extra input is only for forms.
      <div className="justify-self-end [&>input]:hidden">
        <Switch.Root
          nativeButton
          render={<button type="button" />}
          id={id}
          checked={settings[key] ?? false}
          onCheckedChange={(checked) =>
            void change({ ...settings, [key]: checked })
          }
          aria-describedby={id + '-hint'}
          className="flex h-6 w-10 items-center rounded-full border border-input bg-secondary p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-checked:justify-end data-checked:border-primary data-checked:bg-primary"
        >
          <Switch.Thumb className="size-3.5 rounded-full bg-muted-foreground data-checked:bg-primary-foreground" />
        </Switch.Root>
      </div>
    )
  }

  const workspace = layers.find((layer) => layer.id === 'workspace')
  function inherited(layer: SettingsLayer) {
    const parent = layer !== workspace && workspace?.terminalProfile
    if (parent && profiles.includes(parent)) return 'Workspace (' + parent + ')'
    if (profile && profiles.includes(profile)) return 'App (' + profile + ')'
    return defaultLabel
  }

  return (
    <SettingsBrowser
      problem={problem}
      items={{
        theme: {
          label: 'Color theme',
          hint: 'System follows your computer’s appearance.',
          terms: 'light dark',
          wide: true,
          control: (
            <div className="grid max-w-2xl grid-cols-3 gap-3 px-0.5 @sm/content:gap-5">
              {themes.map(({ value, label }) => (
                <label
                  key={value}
                  className="group relative grid min-w-0 justify-items-center gap-2 rounded-md text-ui text-muted-foreground hover:text-foreground has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
                >
                  <input
                    type="radio"
                    name={themeId}
                    value={value}
                    data-tab-focus={
                      settings.colorTheme === value ? '' : undefined
                    }
                    checked={settings.colorTheme === value}
                    onChange={() =>
                      void change({ ...settings, colorTheme: value })
                    }
                    className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
                  />
                  <ThemePreview theme={value} />
                  <span className="flex items-center gap-1">
                    {settings.colorTheme === value && (
                      <Check aria-hidden className="size-icon-sm" />
                    )}
                    {label}
                  </span>
                </label>
              ))}
            </div>
          ),
        },
        languages: {
          label: 'File associations',
          hint: 'A language set in a tab overrides its file extension.',
          showHint: true,
          wide: true,
          terms: [
            'syntax highlighting',
            ...Object.entries(settings.associations ?? {}).flatMap(
              ([ext, lang]) => ['.' + ext, lang],
            ),
          ].join(' '),
          control: (
            <LanguageSettings
              rules={settings.associations}
              save={(associations) =>
                void change({ ...settings, associations })
              }
            />
          ),
        },
        shortcuts: {
          label: 'Keyboard shortcuts',
          showHint: true,
          hint:
            'Choose a command, then press Ctrl' +
            (platform === 'macos' ? ' or Command' : '') +
            ' with a key in the shortcut field.',
          terms: 'hotkeys bindings keys',
          control: (
            <KeyboardSettings
              platform={platform}
              changes={settings.hotkeys}
              save={(hotkeys) => void change({ ...settings, hotkeys })}
            />
          ),
        },
        profile: {
          label: layers.length
            ? 'Terminal profile (app default)'
            : 'Terminal profile',
          hint: layers.length
            ? 'New terminals use the first available shell from the project, workspace or app, in that order.'
            : 'Choose the shell of a new terminal.',
          inputId: layers.length ? undefined : profileId,
          terms: [
            'profile app workspace project default',
            ...profiles,
            ...layers.map((layer) => layer.label),
          ].join(' '),
          overrides:
            layers.length > 0 &&
            layers.map((layer) => (
              <LayerRow
                key={layer.id}
                layer={layer}
                inherited={inherited(layer)}
                profiles={profiles}
                control={(id) =>
                  profileSelect(
                    id,
                    layer.label,
                    layer.terminalProfile,
                    'Not set',
                    (next) => void changeLayer(layer, next),
                  )
                }
              />
            )),
          control: profileSelect(
            profileId,
            layers.length ? 'App' : 'Terminal profile',
            profile,
            defaultLabel,
            (next) => void change({ ...settings, terminalProfile: next }),
            layers.length ? undefined : profileId + '-hint',
          ),
        },
        external: terminalApps
          ? {
              label: 'External terminal',
              hint: 'Choose the app for Open in external terminal.',
              inputId: appId,
              terms: terminalApps.map((app) => app.name).join(' '),
              control: (
                <ChoiceButton
                  label="External terminal"
                  id={appId}
                  value={app ?? ''}
                  choose={(next) =>
                    void change({
                      ...settings,
                      externalTerminal: next || null,
                    })
                  }
                  describedBy={appId + '-hint'}
                  className="w-full"
                  options={[
                    {
                      id: '',
                      name: defaultApp
                        ? 'Default (' + defaultApp.name + ')'
                        : 'Default',
                    },
                    ...terminalApps.map(({ id, name }) => ({ id, name })),
                    ...(missingApp && app
                      ? [{ id: app, name: app + ' (not on this computer)' }]
                      : []),
                  ]}
                />
              ),
            }
          : undefined,
        reader: {
          label: 'Terminal screen reader mode',
          hint: 'Keep text for screen readers. Output may slow down.',
          showHint: true,
          compact: true,
          inputId: readerId,
          terms: 'accessibility',
          control: toggle(readerId, 'terminalScreenReader'),
        },
        access: onManageEngines
          ? {
              label: 'Engine connections',
              hint: 'Turn remote connections on or off and choose what to share with each device.',
              terms:
                'remote access IP port certificates pairing permissions devices',
              control: (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit @lg/content:justify-self-end"
                  onClick={onManageEngines}
                >
                  Manage engines
                </Button>
              ),
            }
          : undefined,
        idle: {
          label: 'Stop the local engine when idle',
          showHint: true,
          hint: 'Skip the 5-minute wait once all clients disconnect and all terminals end. Engines with remote access stay on.',
          terms: 'background quit exit shutdown',
          compact: true,
          inputId: idleId,
          control: toggle(idleId, 'stopEngineWhenIdle'),
        },
        worktrees: source.chooseWorktreeRoot
          ? {
              label: 'Git worktrees',
              wide: true,
              showHint: true,
              hint: 'Automatically open linked worktrees inside the project or this local folder.',
              terms: 'path checkout approvals',
              control: (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 basis-full text-ui wrap-anywhere @lg/content:flex-1">
                      {settings.worktreeRoot
                        ? displayPath(settings.worktreeRoot)
                        : '.worktrees in the projects root'}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        try {
                          const path = await source.chooseWorktreeRoot?.()
                          if (path)
                            await change({ ...settings, worktreeRoot: path })
                        } catch (error) {
                          setProblem(
                            error instanceof Error
                              ? error.message
                              : String(error),
                          )
                        }
                      }}
                    >
                      Choose folder…
                    </Button>
                    {settings.worktreeRoot && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void change({ ...settings, worktreeRoot: null })
                        }
                      >
                        Reset
                      </Button>
                    )}
                  </div>
                  {settings.approvedWorktrees?.map((entry) => (
                    <div
                      key={JSON.stringify(entry)}
                      className="flex items-center gap-3 text-ui"
                    >
                      <div className="grid min-w-0 flex-1 wrap-anywhere">
                        <span>{displayPath(entry.path)}</span>
                        <span className="text-xs text-muted-foreground">
                          {displayPath(entry.project)} (
                          {entry.engine ?? 'Local'})
                        </span>
                      </div>
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        aria-label={`Forget approval for ${displayPath(entry.path)}`}
                        onClick={() =>
                          void change({
                            ...settings,
                            approvedWorktrees:
                              settings.approvedWorktrees?.filter(
                                (item) => item !== entry,
                              ),
                          })
                        }
                      >
                        Forget
                      </Button>
                    </div>
                  ))}
                </>
              ),
            }
          : undefined,
      }}
    />
  )
}

/** The label and the control of a layer of the terminal profile. */
function LayerRow({
  layer,
  inherited,
  profiles,
  control,
}: {
  layer: SettingsLayer
  inherited: string
  profiles: string[]
  control: (id: string) => React.ReactNode
}) {
  const id = useId()
  return (
    <>
      <label htmlFor={id} className="min-w-0 text-ui wrap-anywhere">
        {layer.label}
        {(!layer.terminalProfile ||
          !profiles.includes(layer.terminalProfile)) && (
          <span className="block text-xs text-muted-foreground">
            Uses {inherited}
          </span>
        )}
      </label>
      {control(id)}
    </>
  )
}
