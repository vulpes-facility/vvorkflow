import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronUp,
  Laptop,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react'
import { useContext, useState } from 'react'
import { Button, IconButton } from '@/shared/ui'
import { CloseGuardContext } from '../../model/close-guard'
import { AccessSettings, PeerPermissions } from './access-settings'
import { PermissionNames } from './pairing'
import { AddEngine, type Method } from './add-engine'
import type { EngineSource } from '../../model/engines'
import type { AccessState } from '@/shared/api'

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function mailStatus(mail: AccessState['mail'], address: string) {
  if (!mail) return 'Mail status unavailable'
  if (!mail.active) return 'Mail idle'
  return mail.connected.includes(address.replace(/^localhost:/, '127.0.0.1:'))
    ? 'Mail connected'
    : 'Mail disconnected'
}

export function EngineSettings({
  version,
  source,
}: {
  version?: string
  source: EngineSource
}) {
  const list = useQuery({ queryKey: ['engines'], queryFn: source.list })
  const { access } = source
  const local = useQuery({
    queryKey: ['local-access'],
    queryFn: () => access!.change({ action: 'read' }),
    enabled: !!access,
    refetchInterval: ({ state }) => (state.data?.retrying ? 2000 : false),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const cache = useQueryClient()
  const guard = useContext(CloseGuardContext)
  const [method, setMethod] = useState<Method>()
  const [advanced, setAdvanced] = useState(!access)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [receiving, setReceiving] = useState(false)
  const [confirm, setConfirm] = useState<{
    action: 'use' | 'remove' | 'forget'
    id: string | null
  }>()
  const [notice, setNotice] = useState<string>()
  const blocked = busy || receiving
  function refresh() {
    void cache.invalidateQueries({ queryKey: ['engines'] })
    if (access) void cache.invalidateQueries({ queryKey: ['local-access'] })
  }
  async function apply(
    action: 'use' | 'remove' | 'forget' | 'authorize',
    id: string | null,
  ) {
    if (blocked) return
    setProblem(undefined)
    setBusy(true)
    try {
      if (action === 'authorize' && id !== null) {
        await source.authorize(id)
        refresh()
      } else if (action === 'use') {
        if (guard && !(await guard.confirmAll())) return
        await source.pick(id)
      } else if (id !== null) {
        if (action === 'forget' && access)
          await access.change({ action: 'forget', id: id.slice(5) })
        else await source.remove(id)
        refresh()
      }
    } catch (error) {
      setProblem(message(error))
    } finally {
      setBusy(false)
      setConfirm(undefined)
      setNotice(undefined)
    }
  }
  const localState = local.isError ? undefined : local.data
  const ready = !access || !!(localState?.address && localState.peers)
  const enabled = localState?.enabled ?? ready
  if (method && ready)
    return (
      <AddEngine
        method={method}
        source={source}
        back={() => setMethod(undefined)}
        done={() => {
          setNotice(method === 'pair' ? 'Device paired' : 'Engine added')
          setMethod(undefined)
          setAdvanced(false)
          refresh()
        }}
      />
    )
  const current = list.data?.current
  const devices = localState?.devices ?? []
  const known = list.data?.engines ?? []
  const rows = [
    {
      id: null,
      name: 'Local engine',
      address: local.isError
        ? 'Unavailable'
        : localState
          ? 'Running on this computer'
          : 'This computer',
    },
    ...(enabled ? known : []),
    ...(enabled
      ? devices
          .filter((device) => !known.some((e) => e.id === 'peer-' + device.id))
          .map((device) => ({
            id: 'peer-' + device.id,
            name: device.name || 'Paired device',
            address: device.address ? 'wss://' + device.address : '',
          }))
      : []),
  ]
  const status = localState?.mail
  function start(method: Method) {
    setProblem(undefined)
    setNotice(undefined)
    setConfirm(undefined)
    setMethod(method)
  }
  return (
    <div className="grid min-w-0 gap-4 text-ui">
      {access && (
        <section
          aria-label="Peer connections"
          className="grid min-w-0 gap-3 border-b border-hairline pb-3"
        >
          {local.isLoading && <p role="status">Checking local engine…</p>}
          {local.error ? (
            <div className="grid justify-items-start gap-2">
              <p
                role="alert"
                className="text-xs wrap-anywhere text-destructive"
              >
                {message(local.error)}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void local.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : (
            localState && (
              <AccessSettings
                access={access}
                data={localState}
                disabled={busy || !!confirm || !!editing || local.isFetching}
                onBusy={setBusy}
                onPairing={setReceiving}
                onConnect={() => start('pair')}
              />
            )
          )}
        </section>
      )}
      {!receiving && current && !enabled && (
        <p role="status" className="text-xs">
          Turn on remote connections to resume, or switch to the local engine.
        </p>
      )}
      {!receiving && (
        <section className="grid min-w-0 gap-2" aria-label="Connected devices">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              {enabled ? 'Devices' : 'This window'}
            </h3>
            <IconButton
              icon={RefreshCw}
              label="Refresh connections"
              disabled={blocked || list.isFetching || local.isFetching}
              onClick={refresh}
            />
          </div>
          {list.isLoading && <p role="status">Loading engines…</p>}
          {list.error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {message(list.error)}
            </p>
          )}
          {list.data && (
            <ul
              aria-label="Engines"
              className="grid min-w-0 divide-y divide-hairline"
            >
              {rows.map((engine) => {
                const Icon = engine.id === null ? Laptop : Server
                const selected = engine.id === current
                const unavailable =
                  engine.id !== null &&
                  list.data?.unavailableCredentials?.includes(engine.id)
                const localVersion =
                  engine.id === null ? localState?.version : undefined
                const release = (selected ? version : undefined) ?? localVersion
                const device = devices.find((d) => engine.id === 'peer-' + d.id)
                const incomingOnly = !!device && !device.address
                const isConfirming = confirm?.id === engine.id
                return (
                  <li
                    key={engine.id ?? 'local'}
                    className="grid min-w-0 gap-2 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Icon
                        className="size-icon shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                      <div className="grid min-w-0 flex-1 gap-0.5">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="font-medium wrap-anywhere">
                            {engine.name}
                          </span>
                          {(selected || release) && (
                            <span className="text-xs text-muted-foreground">
                              {release ? 'v' + release : 'Version unavailable'}
                            </span>
                          )}
                        </span>
                        <span className="text-xs wrap-anywhere text-muted-foreground">
                          {engine.address}
                        </span>
                        {device && (
                          <span className="text-xs wrap-anywhere text-muted-foreground">
                            <PermissionNames value={device.permissions} />
                          </span>
                        )}
                        {unavailable ? (
                          <span className="text-xs text-destructive">
                            Credential unavailable
                          </span>
                        ) : (
                          engine.id !== null &&
                          (!device || device.permissions.includes('mail')) && (
                            <span className="text-xs text-muted-foreground">
                              {local.isFetching
                                ? 'Checking mail…'
                                : mailStatus(status, engine.address)}
                            </span>
                          )
                        )}
                      </div>
                      {unavailable && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!ready || blocked || !!editing || !!confirm}
                          aria-label={`Retry access to ${engine.name}`}
                          onClick={() =>
                            void apply(
                              selected ? 'use' : 'authorize',
                              engine.id,
                            )
                          }
                        >
                          Retry access
                        </Button>
                      )}
                      {selected ? (
                        !unavailable && (
                          <span className="text-xs font-medium">In use</span>
                        )
                      ) : (
                        <div className="flex flex-wrap items-center gap-1">
                          {!incomingOnly && (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Switch to ${engine.name}`}
                              disabled={
                                blocked ||
                                !!editing ||
                                (!ready && engine.id !== null)
                              }
                              onClick={() =>
                                setConfirm({ action: 'use', id: engine.id })
                              }
                            >
                              Switch
                            </Button>
                          )}
                          {engine.id !== null && (
                            <IconButton
                              icon={Trash2}
                              label={`Remove ${engine.name}`}
                              disabled={blocked || !!editing}
                              onClick={() =>
                                setConfirm({
                                  action: device ? 'forget' : 'remove',
                                  id: engine.id,
                                })
                              }
                            />
                          )}
                        </div>
                      )}
                    </div>
                    {device &&
                      access &&
                      localState?.managed &&
                      !isConfirming &&
                      (editing === device.id ? (
                        <PeerPermissions
                          access={access}
                          device={device}
                          onBusy={setBusy}
                          onClose={() => setEditing(undefined)}
                        />
                      ) : (
                        <div>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={blocked || !!confirm || !!editing}
                            onClick={() => setEditing(device.id)}
                          >
                            Manage permissions
                          </Button>
                        </div>
                      ))}
                    {isConfirming && (
                      <div className="grid gap-2 rounded-md bg-secondary p-3">
                        <p className="text-xs wrap-anywhere">
                          {confirm.action === 'use'
                            ? `Use ${engine.name} in this window? Other windows stay connected.`
                            : confirm.action === 'forget'
                              ? `Forget ${engine.name} and revoke its access to this device?`
                              : `Remove ${engine.name} and its saved credential from this computer?`}
                        </p>
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => setConfirm(undefined)}
                          >
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            disabled={blocked || !!editing}
                            onClick={() =>
                              void apply(confirm.action, confirm.id)
                            }
                          >
                            {confirm.action === 'use'
                              ? 'Switch window'
                              : confirm.action === 'forget'
                                ? 'Forget device'
                                : 'Remove engine'}
                          </Button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {ready && status && !status.active && rows.length > 1 && (
            <p className="text-xs text-muted-foreground">
              Mail connects when a local agent registers.
            </p>
          )}
          {problem && (
            <p role="alert" className="text-xs wrap-anywhere text-destructive">
              {problem}
            </p>
          )}
          {notice && (
            <p role="status" className="text-xs">
              {notice}
            </p>
          )}
          {ready && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={advanced}
                disabled={blocked || !!editing}
                onClick={() => setAdvanced(!advanced)}
              >
                Advanced
                {advanced ? (
                  <ChevronUp aria-hidden />
                ) : (
                  <ChevronDown aria-hidden />
                )}
              </Button>
            </div>
          )}
          {ready && advanced && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={blocked || !!editing}
                onClick={() => start('certificate')}
              >
                Device certificate
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={blocked || !!editing}
                onClick={() => start('token')}
              >
                Local forward
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
