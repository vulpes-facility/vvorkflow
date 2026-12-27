import { useMutation } from '@tanstack/react-query'
import {
  Check,
  ExternalLink,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Settings as SettingsIcon,
  Sun,
  SunMoon,
} from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { cn, type ColorTheme } from '@/shared/lib'
import { TEXT_SIZES, type ZoomStep } from '@/shared/text-size'
import { Button, SettingsSwitch } from '@/shared/ui'
import { androidSettings } from '../api/settings-storage'
import { useBackLayer } from '../model/back'
import { useFileTextZoom, useTerminalTextZoom } from '../model/text-zoom'
import { AboutRow } from './about-row'
import { IconAction, TopBar } from './controls'

export type OpenSettings = (button: HTMLButtonElement) => void

export function SettingsButton({
  open,
  disabled,
}: {
  open: OpenSettings
  disabled: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  return (
    <IconAction
      ref={button}
      label="Settings"
      icon={SettingsIcon}
      disabled={disabled}
      action={() => {
        if (button.current) open(button.current)
      }}
    />
  )
}

const themes = [
  { value: 'system', name: 'System', icon: SunMoon },
  { value: 'light', name: 'Light', icon: Sun },
  { value: 'dark', name: 'Dark', icon: Moon },
] as const

function Theme({ selected }: { selected: ColorTheme }) {
  const id = useId()
  return (
    <section className="pt-4 pb-3">
      <h2 id={id} className="pb-3 font-medium">
        Color theme
      </h2>
      <div
        role="radiogroup"
        aria-labelledby={id}
        className="grid grid-cols-3 gap-2"
      >
        {themes.map(({ value, name, icon: Icon }) => {
          const checked = value === selected
          return (
            <label
              key={value}
              className={cn(
                'relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg border px-1 py-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
                checked
                  ? 'border-transparent bg-selection ring-2 ring-primary ring-inset'
                  : 'border-input hover:bg-hover',
              )}
            >
              <input
                type="radio"
                name={id}
                value={value}
                checked={checked}
                aria-checked={checked}
                onChange={() => androidSettings.update({ colorTheme: value })}
                className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              />
              {checked && (
                <Check
                  aria-hidden
                  className="absolute top-1.5 right-1.5 size-4"
                />
              )}
              <Icon aria-hidden className="size-5" />
              {name}
            </label>
          )
        })}
      </div>
    </section>
  )
}

function Size({
  label,
  fontSize,
  zoom,
}: {
  label: string
  fontSize: number
  zoom: (step: ZoomStep) => void
}) {
  const id = useId()
  return (
    <div className="flex min-h-16 items-center justify-between gap-2 py-2">
      <span id={id} className="min-w-0 font-medium wrap-anywhere">
        {label}
      </span>
      <div
        role="group"
        aria-labelledby={id}
        className="flex shrink-0 items-center rounded-lg bg-secondary"
      >
        <Button
          variant="ghost"
          size="icon"
          className="size-12"
          aria-label="Decrease"
          disabled={fontSize <= TEXT_SIZES.min}
          onClick={() => zoom(-1)}
        >
          <Minus aria-hidden className="size-5" />
        </Button>
        <Button
          variant="ghost"
          className="h-12 w-16 px-1 tabular-nums"
          onClick={() => zoom(0)}
        >
          <span className="sr-only">Reset size, </span>
          <span aria-live="polite" aria-atomic>
            {fontSize}px
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-12"
          aria-label="Increase"
          disabled={fontSize >= TEXT_SIZES.max}
          onClick={() => zoom(1)}
        >
          <Plus aria-hidden className="size-5" />
        </Button>
      </div>
    </div>
  )
}

function Toggle({
  label,
  hint,
  checked,
  change,
}: {
  label: string
  hint: string
  checked: boolean
  change: (next: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <p id={id + '-hint'} className="text-sm text-muted-foreground">
          {hint}
        </p>
      </div>
      <SettingsSwitch
        id={id}
        touch
        checked={checked}
        onCheckedChange={change}
      />
    </div>
  )
}

interface ReleaseActions {
  checkRelease: () => Promise<string | null>
  openReleasePage: (tag?: string) => Promise<void>
}

function Updates({ checkRelease, openReleasePage }: ReleaseActions) {
  // A manual check always asks again, even after Dismiss or with automatic checks off.
  const check = useMutation({ mutationFn: checkRelease })
  const open = useMutation({ mutationFn: openReleasePage })
  let message = ''
  if (open.isError) message = 'Could not open the release page.'
  else if (check.isError) message = 'Could not check for updates.'
  else if (check.isPending) message = 'Checking for updates…'
  else if (check.isSuccess)
    message = check.data
      ? 'vvorkflow ' + check.data.slice(1) + ' is available.'
      : 'This app is up to date.'
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="outline"
          className="h-12 min-w-0"
          disabled={check.isPending || open.isPending}
          onClick={() => {
            open.reset()
            check.mutate()
          }}
        >
          Check now
        </Button>
        <Button
          variant="outline"
          className="h-12 min-w-0"
          disabled={check.isPending || open.isPending}
          onClick={() => open.mutate(check.data ?? undefined)}
        >
          {check.data ? 'Open release' : 'Releases'}
          <ExternalLink aria-hidden />
        </Button>
      </div>
      <p
        role="status"
        className="flex min-h-12 items-center text-sm wrap-anywhere text-muted-foreground"
      >
        {message}
      </p>
    </>
  )
}

function Reset() {
  const [confirming, setConfirming] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  useLayoutEffect(() => {
    if (confirming) cancel.current?.focus()
    else if (restore.current) button.current?.focus()
    restore.current = confirming
  }, [confirming])
  return confirming ? (
    <section className="grid gap-3 rounded-lg border border-hairline p-4">
      <h2 className="font-semibold">Reset settings?</h2>
      <p className="text-sm">
        This restores the defaults on this phone. Your PCs and drafts stay.
      </p>
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          className="h-12"
          ref={cancel}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </Button>
        <Button
          className="h-12"
          onClick={() => {
            androidSettings.reset()
            setConfirming(false)
          }}
        >
          Reset
        </Button>
      </div>
    </section>
  ) : (
    <Button
      ref={button}
      className="h-12 w-full"
      variant="outline"
      onClick={() => setConfirming(true)}
    >
      <RotateCcw aria-hidden />
      Reset settings
    </Button>
  )
}

export function Settings({
  onClose,
  checkRelease,
  openReleasePage,
}: ReleaseActions & {
  onClose: () => void
}) {
  const settings = useSyncExternalStore(
    androidSettings.subscribe,
    androidSettings.snapshot,
  )
  const terminal = useTerminalTextZoom()
  const file = useFileTextZoom()
  const view = useRef<HTMLElement>(null)
  const [licenses, setLicenses] = useState(false)
  useBackLayer(onClose)
  useBackLayer(licenses ? () => setLicenses(false) : undefined)
  useLayoutEffect(() => {
    view.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (licenses) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [licenses, onClose])
  return (
    <main
      ref={view}
      tabIndex={-1}
      aria-label="Settings"
      className="flex h-full min-h-0 flex-col bg-background outline-none"
    >
      <TopBar title="Settings" detail="This phone" back={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-lg px-4 pb-6">
          <Theme selected={settings.colorTheme} />
          <Size label="Terminal text size" {...terminal} />
          <Size
            label="File text size"
            fontSize={file.fontSize}
            zoom={file.zoom}
          />
          <Toggle
            label="Editor word wrap"
            hint="Wrap long lines in the code editor."
            checked={settings.editorWordWrap}
            change={(editorWordWrap) =>
              androidSettings.update({ editorWordWrap })
            }
          />
          <section className="mt-2 border-t border-hairline pt-2">
            <Toggle
              label="Automatic update checks"
              hint="Check for a new version on startup."
              checked={settings.autoCheckUpdates}
              change={(autoCheckUpdates) =>
                androidSettings.update({ autoCheckUpdates })
              }
            />
            <Updates
              checkRelease={checkRelease}
              openReleasePage={openReleasePage}
            />
          </section>
          <Reset />
          <AboutRow open={licenses} setOpen={setLicenses} />
        </div>
      </div>
    </main>
  )
}
