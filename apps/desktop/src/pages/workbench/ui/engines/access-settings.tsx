import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { SettingsSwitch } from '../settings/settings-switch'
import type { AccessState, DeviceAccess, Permission } from '@/shared/api'
import { Button, Input } from '@/shared/ui'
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
  const [draft, setDraft] = useState<string>()
  const [custom, setCustom] = useState(false)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string>()
  const address = data.address
  const enabled = data.enabled ?? !!address
  const editing = draft !== undefined
  const busy = saving || pairing || disabled || !data.managed || !data.peers
  const chooseAddress = () => {
    const initial = address ?? data.preferredAddress ?? data.addresses[0] ?? ''
    setCustom(!data.addresses.includes(initial))
    setDraft(initial)
    setProblem(undefined)
  }
  async function bind(next: string | null) {
    setProblem(undefined)
    setSaving(true)
    onBusy(true)
    try {
      const saved = await access.change({ action: 'bind', address: next })
      cache.setQueryData<AccessState>(key, saved)
      void cache.invalidateQueries({ queryKey: ['engines'] })
      setDraft(undefined)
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
              disabled={busy || editing}
              onCheckedChange={() => {
                if (enabled) void bind(null)
                else if (
                  data.preferredAddress &&
                  data.addresses.includes(data.preferredAddress)
                )
                  void bind(data.preferredAddress)
                else chooseAddress()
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
      {editing ? (
        <div className="grid min-w-0 gap-2">
          {data.addresses.length > 0 && (
            <label className="grid min-w-0 gap-1 text-xs">
              Local IP address and port
              <select
                className="h-8 w-full min-w-0 rounded-md border border-input bg-popover px-2 text-ui text-foreground focus-visible:outline-ring"
                value={custom ? '' : draft}
                disabled={busy}
                onChange={(event) => {
                  setCustom(!event.target.value)
                  setDraft(event.target.value)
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
          {custom && (
            <label className="grid min-w-0 gap-1 text-xs">
              Custom IP address and port
              <Input
                spellCheck={false}
                value={draft}
                placeholder="100.64.0.2:7879"
                onChange={(e) => setDraft(e.target.value)}
                disabled={busy}
              />
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            Choose a private network such as Tailscale. The engine stays on
            while remote connections are enabled.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setProblem(undefined)
                setDraft(undefined)
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || !draft.trim()}
              onClick={() => void bind(draft.trim())}
            >
              {enabled ? 'Save address' : 'Turn on'}
            </Button>
          </div>
        </div>
      ) : (
        enabled &&
        data.peers && (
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
                    onClick={chooseAddress}
                  >
                    Edit address
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      )}
      {(problem || (!data.retrying && data.problem)) && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem ?? data.problem}
        </p>
      )}
      {!enabled && data.problem && !address && !editing && data.managed && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void bind(null)}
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
  onClose,
  onBusy,
}: {
  access: DeviceAccess
  device: AccessState['devices'][number]
  onClose: () => void
  onBusy: (busy: boolean) => void
}) {
  const [grants, setGrants] = useState<Permission[]>(device.permissions)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const cache = useQueryClient()
  async function save() {
    setSaving(true)
    onBusy(true)
    setError(undefined)
    try {
      const next = await access.change({
        action: 'update',
        id: device.id,
        permissions: grants,
      })
      cache.setQueryData(key, next)
      onClose()
    } catch (reason) {
      setError(String(reason))
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }
  return (
    <div className="grid min-w-0 gap-2 rounded-md bg-secondary p-3">
      <Grants
        clientOnly={device.clientOnly}
        value={grants}
        change={setGrants}
        disabled={saving}
      />
      <span className="text-xs wrap-anywhere text-muted-foreground">
        SHA-256 {device.id}
      </span>
      {error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={
            saving ||
            (device.clientOnly
              ? !grants.includes('files.read')
              : !device.address && !grants.length)
          }
          onClick={() => void save()}
        >
          Save permissions
        </Button>
      </div>
    </div>
  )
}
