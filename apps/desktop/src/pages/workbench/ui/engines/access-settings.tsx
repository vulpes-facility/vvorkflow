import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { AccessState, DeviceAccess, Permission } from '@/shared/api'
import { Button, Input } from '@/shared/ui'
import { Grants, Pairing } from './pairing'

const key = ['local-access']
export function AccessSettings({ access }: { access: DeviceAccess }) {
  const cache = useQueryClient()
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: key,
    queryFn: () => access.change({ action: 'read' }),
    retry: false,
  })
  const [draft, setDraft] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [edit, setEdit] = useState<{ id: string; permissions: Permission[] }>()
  async function change(action: Parameters<DeviceAccess['change']>[0]) {
    setProblem(undefined)
    setSaving(true)
    try {
      const saved = await access.change(action)
      cache.setQueryData<AccessState>(key, saved)
      setEdit(undefined)
    } catch (reason) {
      setProblem(String(reason))
    } finally {
      setSaving(false)
    }
  }
  if (isLoading) return <span role="status">Checking local engine…</span>
  if (!data)
    return (
      <div>
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {String(error)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refetch()}
        >
          Retry
        </Button>
      </div>
    )
  const address = data.address ?? draft ?? data.addresses[0] ?? ''
  const busy = saving || !data.managed
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex min-h-8 items-center gap-2 text-ui">
          <input
            className="size-6 accent-primary"
            type="checkbox"
            role="switch"
            checked={!!data.address}
            disabled={busy || !address.trim()}
            onChange={(event) =>
              void change({
                action: 'bind',
                address: event.target.checked ? address.trim() : null,
              })
            }
          />
          Allow external connections
        </label>
        {!data.managed && (
          <span className="text-xs text-muted-foreground">
            Managed outside the app
          </span>
        )}
      </div>
      {data.address ? (
        <div className="grid min-w-0 gap-2">
          <span className="text-xs text-muted-foreground">
            Address for the other device
          </span>
          <Input
            aria-label="Connection address"
            readOnly
            value={'wss://' + data.address}
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
          {data.managed && (
            <Pairing key={data.address} access={access} target={null} />
          )}
        </div>
      ) : (
        data.managed && (
          <div className="grid gap-2">
            <label className="grid gap-1 text-xs">
              Local IP address and port
              <Input
                spellCheck={false}
                value={address}
                placeholder="100.64.0.2:7879"
                onChange={(e) => setDraft(e.target.value)}
                disabled={busy}
              />
            </label>
            {data.addresses.length > 1 && (
              <div className="flex flex-wrap gap-1">
                {data.addresses.map((a) => (
                  <Button
                    type="button"
                    key={a}
                    size="sm"
                    variant="outline"
                    className="h-auto min-h-7 max-w-full break-all whitespace-normal"
                    onClick={() => setDraft(a)}
                    disabled={busy}
                  >
                    {a}
                  </Button>
                ))}
              </div>
            )}
            {data.problem && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void change({ action: 'bind', address: null })}
              >
                Clear saved address
              </Button>
            )}
          </div>
        )
      )}
      {(problem || data.problem) && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem ?? data.problem}
        </p>
      )}
      {data.devices.length > 0 && (
        <ul aria-label="Paired devices" className="grid min-w-0 gap-2">
          {data.devices.map((device) => (
            <li
              className="grid min-w-0 gap-2 border-t border-hairline pt-2"
              key={device.id}
            >
              <div className="flex flex-wrap items-center gap-2">
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="text-ui font-medium wrap-anywhere">
                    {device.name || 'Paired device'}
                  </span>
                  <span className="text-xs wrap-anywhere text-muted-foreground">
                    {device.permissions.join(', ')}
                  </span>
                  <code
                    className="text-xs wrap-anywhere text-muted-foreground"
                    title={device.id}
                  >
                    SHA-256 {device.id.slice(0, 16)}
                  </code>
                </div>
                {edit?.id !== device.id && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setEdit(device)}
                  >
                    Manage
                  </Button>
                )}
              </div>
              {edit?.id === device.id && (
                <>
                  <Grants
                    value={edit.permissions}
                    disabled={busy}
                    change={(permissions) => setEdit({ ...edit, permissions })}
                  />
                  <p className="text-xs text-muted-foreground">
                    Changes disconnect this device. Its terminal sessions stay
                    on the engine.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || edit.permissions.length === 0}
                      onClick={() => void change({ action: 'update', ...edit })}
                    >
                      Save permissions
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setEdit(undefined)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void change({
                          action: 'update',
                          id: device.id,
                          permissions: [],
                        })
                      }
                    >
                      Revoke access
                    </Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
