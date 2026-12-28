import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronUp,
  Laptop,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react'
import { useContext, useRef, useState } from 'react'
import { draftWarning, errorText } from '@/shared/lib'
import { Button, DialogDescription, IconButton, Input } from '@/shared/ui'
import { CloseGuardContext } from '../../model/close-guard'
import { ServerUpdate } from './server-update'
import { AccessSettings } from './access-settings'
import { EngineDialog } from './engine-dialog'
import { Grants, PermissionNames } from './pairing'
import { AddEngine, type Method } from './add-engine'
import type { EngineSource } from '../../model/engines'
import {
  accessDisplay,
  isTauri,
  readSurfaceDisplay,
  engineDisplay,
  type AccessState,
  type Permission,
} from '@/shared/api'

const questions = {
  remove: {
    title: 'Remove',
    action: 'Remove engine',
    description:
      'This deletes the saved connection and its credential from this computer.',
  },
  forget: {
    title: 'Forget',
    action: 'Forget device',
    description:
      'This revokes access to this computer. To reconnect, pair the device again.',
  },
}

type EngineAction = keyof typeof questions | 'permissions' | 'route'

function mailStatus(mail: AccessState['mail'], address: string) {
  if (!mail) return 'Pager status unavailable'
  if (!mail.active) return 'Pager idle'
  return mail.connected.includes(address.replace(/^localhost:/, '127.0.0.1:'))
    ? 'Pager connected'
    : 'Pager disconnected'
}

export function EngineSettings({
  version,
  serverUpdate,
  source,
}: {
  version?: string
  serverUpdate?: boolean
  source: EngineSource
}) {
  const list = useQuery({ queryKey: ['engines'], queryFn: source.list })
  const latest = useQuery({
    queryKey: ['engine-summaries'],
    queryFn: () => readSurfaceDisplay('engines'),
    enabled: isTauri(),
    retry: false,
    gcTime: 0,
  }).data?.display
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
  const [problem, setProblem] = useState<{ id: string; message: string }>()
  const [busy, setBusy] = useState(false)
  const trigger = useRef<{ button: HTMLElement; index: number }>(null)
  const engineList = useRef<HTMLUListElement>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const [receiving, setReceiving] = useState(false)
  const [confirm, setConfirm] = useState<{
    open: boolean
    action: EngineAction
    grants?: Permission[]
    /** The address that the owner enters for a paired device. */
    address?: string
    id: string | null
    name: string
  }>()
  const [notice, setNotice] = useState<string>()
  // A removal also deletes the local drafts: count them for the question.
  const removing =
    confirm?.open &&
    (confirm.action === 'remove' || confirm.action === 'forget')
      ? confirm.id
      : null
  const drafts = useQuery({
    queryKey: ['engine-drafts', removing],
    queryFn: () => source.drafts!(removing!),
    enabled: !!removing && !!source.drafts,
    gcTime: 0,
    retry: false,
  })
  const counting = !!removing && !!source.drafts && drafts.isPending
  const warning =
    removing && source.drafts && !counting
      ? draftWarning(drafts.isError ? null : drafts.data!, 'engine')
      : undefined
  const summary = access && accessDisplay(cache, latest)
  const preview =
    summary && !local.data
      ? {
          ...summary,
          enabled: list.data?.remoteEnabled ?? summary.enabled,
          address: null,
          addresses: [],
          devices: [],
          problem: null,
        }
      : undefined
  const waitingForAccess = !!access && (local.isFetching || !local.isSuccess)
  const blocked = busy || receiving || waitingForAccess
  async function refresh() {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['engines'] }),
      access && cache.invalidateQueries({ queryKey: ['local-access'] }),
    ])
  }
  function clearProblem(id: string | null) {
    setProblem((previous) => (previous?.id === id ? undefined : previous))
  }
  // The window that uses the engine loads again with the credential: its
  // backup comes first, as for each move of a window.
  async function retry(id: string, selected: boolean) {
    if (blocked) return
    setNotice(undefined)
    setBusy(true)
    const work = async () => {
      if (selected && !(await guard.confirmAll())) return
      await source.authorize(id)
      clearProblem(id)
      await refresh()
    }
    await work()
      .catch((error: unknown) => setProblem({ id, message: errorText(error) }))
      .finally(() => setBusy(false))
  }
  // A removal moves the next row to this position, or leaves the previous
  // row at the end of the list.
  function restoreFocus() {
    const target = trigger.current
    if (target?.button.isConnected && !target.button.matches(':disabled'))
      return target.button
    const rows = engineList.current?.children
    const row = rows && target && rows[Math.min(target.index, rows.length - 1)]
    if (!(row instanceof HTMLElement)) return refreshButton.current
    return row.querySelector<HTMLButtonElement>('button:enabled') ?? row
  }
  // Some backups can be gone: ask the next question with the new count.
  function refetchAndThrow(error: unknown): never {
    void drafts.refetch()
    throw error
  }
  async function apply() {
    if (!confirm?.open || !available) return
    const { action, id, grants } = confirm
    if (action === 'permissions') {
      if (!access || !device || !grants) return
      const next = await access.change({
        action: 'update',
        id: device.id,
        permissions: grants,
      })
      cache.setQueryData(['local-access'], next)
      return
    } else if (action === 'route') {
      if (!access || !device) return
      const next = await access.change({
        action: 'route',
        id: device.id,
        address: confirm.address ?? '',
      })
      cache.setQueryData(['local-access'], next)
      await refresh()
      return
    } else if (id !== null) {
      if (action === 'forget') {
        if (!access || !device) return
        await access
          .change({ action: 'forget', id: device.id })
          .catch(refetchAndThrow)
      } else await source.remove(id).catch(refetchAndThrow)
      clearProblem(id)
      await refresh()
    }
    setNotice(undefined)
  }
  const localState = local.data
  const ready =
    !access || !!(local.isSuccess && localState?.address && localState.peers)
  const enabled = localState?.enabled ?? preview?.enabled ?? ready
  const shown = localState ?? preview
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
          void refresh()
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
  ].map((engine) => {
    const device = devices.find((d) => engine.id === 'peer-' + d.id)
    const selected = engine.id === current
    return {
      ...engine,
      device,
      selected,
      forget: !selected && !!device && !!access,
      remove: !selected && engine.id !== null && !device,
      permissions: !!device && !!access && localState?.managed,
      // Only the owner of this computer enters the address of a device
      // that has a return route. Pairing never sends one.
      route:
        !!device?.address &&
        !device.clientOnly &&
        !!access &&
        localState?.managed,
    }
  })
  // A refresh can take away the row or change which actions it offers.
  const target = confirm && rows.find((row) => row.id === confirm.id)
  const device = target?.device
  const available = !!(confirm && target?.[confirm.action] && !blocked)
  if (confirm?.open && !available) setConfirm({ ...confirm, open: false })
  const question =
    confirm && confirm.action !== 'permissions' && confirm.action !== 'route'
      ? questions[confirm.action]
      : undefined
  const status = localState?.mail
  function start(method: Method) {
    setNotice(undefined)
    setMethod(method)
  }
  return (
    <div className="grid min-w-0 gap-4 text-ui">
      {access && (
        <section
          aria-label="Peer connections"
          className="grid min-w-0 gap-3 border-b border-hairline pb-3"
        >
          {local.isLoading && !shown && (
            <p role="status">Checking local engine…</p>
          )}
          {shown && (
            <AccessSettings
              access={access}
              data={shown}
              disabled={busy || waitingForAccess}
              onBusy={setBusy}
              onPairing={setReceiving}
              onConnect={() => start('pair')}
            />
          )}
          {local.error && (
            <div className="grid justify-items-start gap-2">
              <p
                role="alert"
                className="text-xs wrap-anywhere text-destructive"
              >
                {errorText(local.error)}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void local.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
        </section>
      )}
      {!receiving && current && !enabled && (
        <p role="status" className="text-xs">
          Turn on remote connections to resume, or open a local workspace from
          Workspaces.
        </p>
      )}
      {!receiving && (
        <section className="grid min-w-0 gap-2" aria-label="Connected devices">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              {enabled ? 'Devices' : 'This window'}
            </h3>
            <IconButton
              ref={refreshButton}
              icon={RefreshCw}
              label="Refresh connections"
              disabled={blocked || list.isFetching || local.isFetching}
              onClick={() => void refresh()}
            />
          </div>
          {list.isLoading && <p role="status">Loading engines…</p>}
          {list.error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {errorText(list.error)}
            </p>
          )}
          {list.data && (
            <ul
              ref={engineList}
              aria-label="Engines"
              className="grid min-w-0 divide-y divide-hairline"
            >
              {rows.map((engine, index) => {
                const Icon = engine.id === null ? Laptop : Server
                const { selected, device } = engine
                const unavailable =
                  engine.id !== null &&
                  list.data?.unavailableCredentials?.includes(engine.id)
                const localVersion =
                  engine.id === null
                    ? (localState?.buildLabel ?? localState?.version)
                    : undefined
                const { facts, reachability } = engineDisplay(
                  cache,
                  engine.id,
                  latest,
                )
                const release =
                  (selected ? version : undefined) ??
                  localVersion ??
                  facts?.buildLabel ??
                  facts?.engineVersion
                function ask(button: HTMLElement, action: EngineAction) {
                  // In WebKit a click can focus the row. Escape can arrive
                  // before the dialog moves focus to Cancel.
                  button.focus({ preventScroll: true })
                  trigger.current = { button, index }
                  setConfirm({
                    open: true,
                    action,
                    grants:
                      action === 'permissions'
                        ? device?.permissions
                        : undefined,
                    address:
                      action === 'route'
                        ? (device?.address ?? undefined)
                        : undefined,
                    id: engine.id,
                    name: engine.name,
                  })
                }
                return (
                  <li
                    key={engine.id ?? 'local'}
                    tabIndex={-1}
                    className="grid min-w-0 gap-2 py-2 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {selected && engine.id !== null && serverUpdate ? (
                        // It occupies the engine icon slot.
                        <ServerUpdate className="-m-1" />
                      ) : (
                        <Icon
                          className="size-icon shrink-0 text-muted-foreground"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                      )}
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
                              {status
                                ? mailStatus(status, engine.address)
                                : reachability === 'offline'
                                  ? 'Last seen offline'
                                  : !shown && local.isFetching
                                    ? 'Checking Pager…'
                                    : 'Pager status unavailable'}
                            </span>
                          )
                        )}
                      </div>
                      {unavailable && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!ready || blocked}
                          aria-label={`Retry access to ${engine.name}`}
                          onClick={() => void retry(engine.id, selected)}
                        >
                          Retry access
                        </Button>
                      )}
                      {selected
                        ? !unavailable && (
                            <span className="text-xs font-medium">In use</span>
                          )
                        : (engine.remove || engine.forget) && (
                            <IconButton
                              icon={Trash2}
                              label={`Remove ${engine.name}`}
                              disabled={blocked}
                              aria-haspopup="dialog"
                              onClick={(event) =>
                                ask(
                                  event.currentTarget,
                                  engine.forget ? 'forget' : 'remove',
                                )
                              }
                            />
                          )}
                    </div>
                    {(engine.permissions || engine.route) && (
                      <div className="flex flex-wrap gap-1">
                        {engine.permissions && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-haspopup="dialog"
                            disabled={blocked}
                            onClick={(event) =>
                              ask(event.currentTarget, 'permissions')
                            }
                          >
                            Manage permissions
                          </Button>
                        )}
                        {engine.route && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-haspopup="dialog"
                            disabled={blocked}
                            onClick={(event) =>
                              ask(event.currentTarget, 'route')
                            }
                          >
                            Change address
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {ready && status && !status.active && rows.length > 1 && (
            <p className="text-xs text-muted-foreground">
              Pager connects when a local agent registers.
            </p>
          )}
          {problem && (
            <p role="alert" className="text-xs wrap-anywhere text-destructive">
              {problem.message}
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
                disabled={blocked}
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
                disabled={blocked}
                onClick={() => start('certificate')}
              >
                Device certificate
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={blocked}
                onClick={() => start('token')}
              >
                Local forward
              </Button>
            </div>
          )}
        </section>
      )}
      {confirm && (
        <EngineDialog
          open={confirm.open}
          disabled={
            counting ||
            (confirm.action === 'route' && !confirm.address?.trim()) ||
            (confirm.grants &&
              (device?.clientOnly
                ? !confirm.grants.includes('files.read')
                : !device?.address && !confirm.grants.length))
          }
          title={
            question
              ? `${question.title} ${confirm.name}?`
              : confirm.action === 'route'
                ? `Change address of ${confirm.name}`
                : `Manage permissions for ${confirm.name}`
          }
          action={
            question?.action ??
            (confirm.action === 'route' ? 'Save address' : 'Save permissions')
          }
          destructive={
            confirm.action === 'forget' || confirm.action === 'remove'
          }
          onSubmit={apply}
          onClose={() => setConfirm({ ...confirm, open: false })}
          finalFocus={restoreFocus}
        >
          {question ? (
            <DialogDescription>
              {warning
                ? `${question.description} ${warning}`
                : question.description}
            </DialogDescription>
          ) : confirm.action === 'route' ? (
            <>
              <label className="grid min-w-0 gap-1 text-xs font-medium">
                Address
                <Input
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- The dialog moves the focus to its field when it opens.
                  autoFocus
                  value={confirm.address ?? ''}
                  placeholder="build-box:7879"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) =>
                    setConfirm({ ...confirm, address: event.target.value })
                  }
                />
              </label>
              <DialogDescription className="text-xs">
                Enter a host name or an IP address of the other computer, with
                its port. This computer checks the certificate of the device on
                each connection.
              </DialogDescription>
            </>
          ) : (
            confirm.grants &&
            device && (
              <>
                <Grants
                  clientOnly={device.clientOnly}
                  value={confirm.grants}
                  change={(grants) => setConfirm({ ...confirm, grants })}
                />
                <DialogDescription className="text-xs select-text">
                  SHA-256 <span className="block font-mono">{device.id}</span>
                </DialogDescription>
              </>
            )
          )}
        </EngineDialog>
      )}
    </div>
  )
}
