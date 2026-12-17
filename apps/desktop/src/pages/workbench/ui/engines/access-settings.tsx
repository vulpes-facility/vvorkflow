import { useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import { SettingsSwitch } from '../settings/settings-switch'
import type { AccessState, DeviceAccess, Permission } from '@/shared/api'
import { Button, DialogDescription, Input } from '@/shared/ui'
import { EngineDialog } from './engine-dialog'
import { Grants, Pairing } from './pairing'

const key = ['local-access']

/** Keep the listener, outgoing links and device controls under one switch. */
export function AccessSettings({
  access,
  data,
  disabled,
  onBusy,
  onPairing,
  onConnect,
}: {
  access: DeviceAccess
  data: AccessState
  disabled: boolean
  onBusy: (busy: boolean) => void
  onPairing: (active: boolean) => void
  onConnect: () => void
}) {
  const cache = useQueryClient()
  const switchId = useId()
  const [pairing, setPairing] = useState(false)
  const [draft, setDraft] = useState<{
    editing: boolean
    custom: boolean
    value: string
  }>()
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string>()
  const address = data.address
  const enabled = data.enabled ?? !!address
  // A change in another window must not turn Save address into Turn on.
  const editing = draft?.editing ?? enabled
  const changed = editing !== enabled
  const trigger = useRef<HTMLElement>(null)
  const busy = saving || pairing || disabled || !data.managed || !data.peers
  const chooseAddress = (button: HTMLElement | null) => {
    button?.focus({ preventScroll: true })
    trigger.current = button
    const initial = address ?? data.preferredAddress ?? data.addresses[0] ?? ''
    setDraft({
      editing: enabled,
      custom: !data.addresses.includes(initial),
      value: initial,
    })
  }
  async function bind(address: string | null) {
    const saved = await access.change({ action: 'bind', address })
    setProblem(undefined)
    cache.setQueryData<AccessState>(key, saved)
    void cache.invalidateQueries({ queryKey: ['engines'] })
  }
  async function turnOff() {
    setSaving(true)
    onBusy(true)
    try {
      await bind(null)
    } catch (reason) {
      setProblem(String(reason))
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }
  return (
    <div className="grid min-w-0 gap-3">
      {!pairing && (
        <div className="grid min-w-0 gap-1">
          <div className="flex min-h-6 items-center justify-between gap-3 text-ui font-medium">
            <label htmlFor={switchId}>Remote connections</label>
            <SettingsSwitch
              id={switchId}
              checked={enabled}
              disabled={busy}
              onCheckedChange={(checked) => {
                if (checked) chooseAddress(document.getElementById(switchId))
                else void turnOff()
              }}
            />
          </div>
          <p id={switchId + '-hint'} className="text-xs text-muted-foreground">
            {!data.peers
              ? 'Restart the local engine with the updated version to manage peer connections.'
              : !data.managed
                ? 'Managed outside the app'
                : enabled
                  ? 'Turning this off disconnects peers in all windows. Saved devices stay paired.'
                  : 'Connect to other devices and let them connect to this one.'}
          </p>
        </div>
      )}
      <EngineDialog
        open={draft !== undefined}
        title={
          editing
            ? 'Edit the address of this device'
            : 'Turn on remote connections on this device'
        }
        action={editing ? 'Save address' : 'Turn on'}
        disabled={busy || changed || !draft?.value.trim()}
        onSubmit={() => bind((draft?.value ?? '').trim())}
        onClose={() => setDraft(undefined)}
        finalFocus={() =>
          trigger.current?.isConnected
            ? trigger.current
            : document.getElementById(switchId)
        }
      >
        {data.addresses.length > 0 && (
          <label className="grid min-w-0 gap-1 text-xs">
            Local IP address and port
            <select
              className="h-8 w-full min-w-0 rounded-md border border-input bg-popover px-2 text-ui text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              value={draft?.custom ? '' : (draft?.value ?? '')}
              disabled={busy}
              onChange={(event) => {
                const value = event.target.value
                setDraft({ editing, custom: !value, value })
              }}
            >
              {data.addresses.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
              <option value="">Custom address…</option>
            </select>
          </label>
        )}
        {draft?.custom && (
          <label className="grid min-w-0 gap-1 text-xs">
            Custom IP address and port
            <Input
              spellCheck={false}
              value={draft.value}
              placeholder="100.64.0.2:7879"
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
              disabled={busy}
            />
          </label>
        )}
        <DialogDescription className="text-xs">
          Choose a private network such as Tailscale. The engine stays on while
          remote connections are enabled.
        </DialogDescription>
        {changed && (
          <p role="alert" className="text-xs text-destructive">
            Remote connections changed in another window. Cancel and open the
            dialog again.
          </p>
        )}
      </EngineDialog>
      {enabled && data.peers && (
        <div className="grid min-w-0 gap-2">
          {data.retrying && (
            <p
              role="status"
              className="text-xs wrap-anywhere text-muted-foreground"
            >
              {data.problem} Retrying automatically.
            </p>
          )}
          {address && (
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
              This device
              <Input
                aria-label="Connection address"
                readOnly
                value={'wss://' + address}
                onFocus={(event) => event.currentTarget.select()}
                onClick={(event) => event.currentTarget.select()}
              />
            </label>
          )}
          {data.managed && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {address && !pairing && (
                <Button size="sm" disabled={busy} onClick={onConnect}>
                  Pair a device
                </Button>
              )}
              {address && (
                <Pairing
                  key={address}
                  access={access}
                  target={null}
                  disabled={busy}
                  onBusy={(value) => {
                    setPairing(value)
                    onPairing(value)
                  }}
                />
              )}
              {!pairing && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-haspopup="dialog"
                  onClick={(event) => chooseAddress(event.currentTarget)}
                >
                  Edit address
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {(problem || (!data.retrying && data.problem)) && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem ?? data.problem}
        </p>
      )}
      {!enabled && data.problem && !address && data.managed && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void turnOff()}
        >
          Keep connections off
        </Button>
      )}
    </div>
  )
}

export function PeerPermissions({
  access,
  device,
  name,
  disabled,
}: {
  access: DeviceAccess
  device: AccessState['devices'][number]
  name: string
  disabled: boolean
}) {
  const [draft, setDraft] = useState<Permission[]>()
  const grants = draft ?? device.permissions
  const trigger = useRef<HTMLButtonElement>(null)
  const cache = useQueryClient()
  async function save() {
    const next = await access.change({
      action: 'update',
      id: device.id,
      permissions: grants,
    })
    cache.setQueryData(key, next)
  }
  return (
    <div>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true })
          setDraft(device.permissions)
        }}
      >
        Manage permissions
      </Button>
      <EngineDialog
        open={draft !== undefined}
        title={`Manage permissions for ${name}`}
        action="Save permissions"
        disabled={
          device.clientOnly
            ? !grants.includes('files.read')
            : !device.address && !grants.length
        }
        onSubmit={save}
        onClose={() => setDraft(undefined)}
        finalFocus={() => trigger.current}
      >
        <Grants
          clientOnly={device.clientOnly}
          value={grants}
          change={setDraft}
        />
        <DialogDescription className="text-xs wrap-anywhere select-text">
          SHA-256 <span className="block font-mono">{device.id}</span>
        </DialogDescription>
      </EngineDialog>
    </div>
  )
}
