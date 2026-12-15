import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronUp,
  Laptop,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react'
import { useContext, useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  IconButton,
} from '@/shared/ui'
import { CloseGuardContext } from '../../model/close-guard'
import { AccessSettings } from './access-settings'
import { AddEngine, type Method } from './add-engine'
import type { EngineSource } from '../../model/engines'
import type { AccessState } from '@/shared/api'

interface EnginesDialogProps {
  version?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  source: EngineSource
}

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

export function EnginesDialog({
  open,
  onOpenChange,
  ...props
}: EnginesDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 grid-cols-1 sm:max-w-lg">
        <Manager {...props} />
      </DialogContent>
    </Dialog>
  )
}

function Manager({
  version,
  source,
}: Pick<EnginesDialogProps, 'version' | 'source'>) {
  const list = useQuery({ queryKey: ['engines'], queryFn: source.list })
  const { access } = source
  const local = useQuery({
    queryKey: ['local-access'],
    queryFn: () => access!.change({ action: 'read' }),
    enabled: !!access,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const cache = useQueryClient()
  const guard = useContext(CloseGuardContext)
  const [method, setMethod] = useState<Method>()
  const [advanced, setAdvanced] = useState(!access)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [receiving, setReceiving] = useState(false)
  const [confirm, setConfirm] = useState<{
    action: 'use' | 'remove'
    id: string | null
  }>()
  const [notice, setNotice] = useState<string>()
  const blocked = busy || receiving
  function refresh() {
    void cache.invalidateQueries({ queryKey: ['engines'] })
    if (access) void cache.invalidateQueries({ queryKey: ['local-access'] })
  }
  async function apply() {
    if (!confirm || blocked) return
    setProblem(undefined)
    setBusy(true)
    try {
      if (confirm.action === 'use') {
        if (guard && !(await guard.confirmAll())) return
        await source.pick(confirm.id)
      } else if (confirm.id !== null) {
        await source.remove(confirm.id)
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
  if (method)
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
  const localState = local.isError ? undefined : local.data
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
    ...(list.data?.engines ?? []),
  ]
  const status = localState?.mail
  function start(method: Method) {
    setProblem(undefined)
    setNotice(undefined)
    setConfirm(undefined)
    setMethod(method)
  }
  return (
    <>
      <DialogHeader className="gap-1 pr-7">
        <DialogTitle>Engines</DialogTitle>
        <DialogDescription>
          {receiving
            ? 'Review the request to pair with this computer.'
            : 'Pair devices for agent mail while keeping your current workbench.'}
        </DialogDescription>
      </DialogHeader>
      {!receiving && (
        <section className="grid min-w-0 gap-2" aria-label="Engine connections">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              Workbench and mail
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
                const localVersion =
                  engine.id === null ? localState?.version : undefined
                const release = (selected ? version : undefined) ?? localVersion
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
                        {engine.id !== null && (
                          <span className="text-xs text-muted-foreground">
                            {local.isFetching
                              ? 'Checking mail…'
                              : mailStatus(status, engine.address)}
                          </span>
                        )}
                      </div>
                      {selected ? (
                        <span className="text-xs font-medium">In use</span>
                      ) : (
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Switch to ${engine.name}`}
                            disabled={blocked}
                            onClick={() =>
                              setConfirm({ action: 'use', id: engine.id })
                            }
                          >
                            Switch
                          </Button>
                          {engine.id !== null && (
                            <IconButton
                              icon={Trash2}
                              label={`Remove ${engine.name}`}
                              disabled={blocked}
                              onClick={() =>
                                setConfirm({ action: 'remove', id: engine.id })
                              }
                            />
                          )}
                        </div>
                      )}
                    </div>
                    {isConfirming && (
                      <div className="grid gap-2 rounded-md bg-secondary p-3">
                        <p className="text-xs wrap-anywhere">
                          {confirm.action === 'use'
                            ? `Switch the workbench to ${engine.name} and restart the app? Mail alone does not require switching.`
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
                            disabled={blocked}
                            onClick={() => void apply()}
                          >
                            {confirm.action === 'use'
                              ? 'Switch and restart'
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
          {status && !status.active && rows.length > 1 && (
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
          <div className="flex flex-wrap items-center gap-2">
            {access && (
              <Button
                size="sm"
                disabled={blocked}
                onClick={() => start('pair')}
              >
                <Plus aria-hidden />
                Pair a device
              </Button>
            )}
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
          {advanced && (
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
      {access && (
        <section
          aria-label="External connections"
          className="grid min-w-0 gap-2 border-t border-hairline pt-4"
        >
          <h3 className="text-xs font-medium text-muted-foreground">
            Access to this computer
          </h3>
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
            local.data && (
              <AccessSettings
                access={access}
                data={local.data}
                disabled={busy || !!confirm || local.isFetching}
                onBusy={setBusy}
                onPairing={setReceiving}
              />
            )
          )}
        </section>
      )}
    </>
  )
}
