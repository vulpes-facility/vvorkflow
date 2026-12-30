import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  enginesKey,
  pairingPresets,
  type DeviceAccess,
  type PairPrompt,
  type PairTarget,
  type Permission,
} from '@/shared/api'
import { Button, Checkbox } from '@/shared/ui'
import { errorText } from '@/shared/lib'
import { baseKeys } from '../../model/query-keys'

const choices: [Permission, string][] = [
  ['mail', 'Pager'],
  ['files.read', 'Read files'],
  ['files.write', 'Change files'],
  ['terminal', 'Run terminals'],
  ['admin', 'View Pager and stop the engine'],
]
export function PermissionNames({ value }: { value: Permission[] }) {
  if (!value.length) return 'Nothing shared'
  return choices
    .filter(([permission]) => value.includes(permission))
    .map(([, label]) => label)
    .join(', ')
}

export function Grants({
  value,
  change,
  clientOnly = false,
  disabled = false,
}: {
  value: Permission[]
  change: (value: Permission[]) => void
  clientOnly?: boolean
  disabled?: boolean
}) {
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-1">
      <legend className="mb-1 text-xs font-medium">
        Share from this device
      </legend>
      <div
        role="group"
        aria-label="Permission presets"
        className="flex flex-wrap gap-1"
      >
        {pairingPresets.map(({ label, peer, client }) => {
          const permissions = clientOnly ? client : peer
          return permissions ? (
            <Button
              key={label}
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() => change([...permissions])}
            >
              {label}
            </Button>
          ) : null
        })}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {choices
          .filter(([key]) => !clientOnly || (key !== 'admin' && key !== 'mail'))
          .map(([permission, label]) => (
            <label
              key={permission}
              className="flex min-h-7 items-center gap-2 text-ui"
            >
              <Checkbox
                checked={value.includes(permission)}
                onChange={(e) =>
                  change(
                    e.target.checked
                      ? [...value, permission]
                      : value.filter((x) => x !== permission),
                  )
                }
              />
              {label}
            </label>
          ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {clientOnly
          ? 'This device can connect to this PC only. Select Read files to open a workspace.'
          : 'The other device chooses what to share with you.'}
      </p>
      {value.includes('terminal') && (
        <p className="text-xs font-medium">
          Terminal access lets this device run commands with your account, so it
          can also read and change files outside the shared projects.
        </p>
      )}
    </fieldset>
  )
}

/** Only the open view that began this attempt can confirm it. */
export function Pairing({
  access,
  target,
  disabled = false,
  onPaired,
  onBusy,
}: {
  access: DeviceAccess
  target: PairTarget | null
  disabled?: boolean
  onPaired?: () => void
  onBusy?: (busy: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState<PairPrompt>()
  const [grants, setGrants] = useState<Permission[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [paired, setPaired] = useState(false)
  const active = useRef<string | undefined>(undefined)
  const cache = useQueryClient()
  function reset() {
    active.current = undefined
    setBusy(false)
    onBusy?.(false)
    setPrompt(undefined)
    setConfirmed(false)
    setGrants([])
  }
  function cancel() {
    const id = active.current
    reset()
    if (id) void access.decide(id, null).catch(() => {})
  }
  function start() {
    if (disabled || active.current) return
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    active.current = id
    setBusy(true)
    onBusy?.(true)
    setProblem(undefined)
    setPaired(false)
    void access
      .pair(id, target, (info) => {
        if (active.current === id) setPrompt(info)
      })
      .then(() => {
        void cache.invalidateQueries({ queryKey: baseKeys.localAccess })
        void cache.invalidateQueries({ queryKey: enginesKey })
        if (active.current === id) {
          setPaired(true)
          onPaired?.()
        }
      })
      .catch((reason: unknown) => {
        if (active.current === id) setProblem(errorText(reason))
      })
      .finally(() => {
        if (active.current === id) reset()
      })
  }
  useEffect(
    () => () => {
      const id = active.current
      active.current = undefined
      if (id) void access.decide(id, null).catch(() => {})
    },
    [access],
  )
  async function approve() {
    const id = active.current
    if (!id || !prompt || confirmed) return
    setConfirmed(true)
    try {
      await access.decide(id, grants)
    } catch (reason) {
      if (active.current === id) {
        setProblem(errorText(reason))
        cancel()
      }
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      {!busy && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={target ? 'default' : 'secondary'}
            disabled={disabled}
            onClick={start}
          >
            {target ? 'Pair' : 'Allow pairing'}
          </Button>
          {paired && (
            <span role="status" className="text-xs">
              Device paired
            </span>
          )}
        </div>
      )}
      {busy && (
        <div className="grid min-w-0 gap-3 rounded-md border border-hairline p-3">
          <div role="status" className="grid min-w-0 gap-1">
            {prompt ? (
              <>
                <p className="text-ui font-medium wrap-anywhere">
                  {prompt.address}
                </p>
                <p className="text-xl font-semibold tracking-widest tabular-nums">
                  {prompt.code}
                </p>
                <p className="text-xs">
                  {confirmed
                    ? 'Waiting for the other device to confirm…'
                    : 'Compare all eight digits. If they match, confirm on both devices within 90 seconds.'}
                </p>
              </>
            ) : (
              <p className="text-ui">
                {target
                  ? 'Connecting to the other device…'
                  : 'Waiting for a request for up to two minutes. On the other device, open Settings → Engine and pair with the address above.'}
              </p>
            )}
          </div>
          {prompt && (
            <Grants
              clientOnly={prompt.clientOnly}
              value={grants}
              change={setGrants}
              disabled={confirmed}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {prompt && !confirmed && (
              <Button
                size="sm"
                type="button"
                disabled={prompt.clientOnly && !grants.includes('files.read')}
                onClick={() => void approve()}
              >
                Codes match
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              {prompt && !confirmed ? 'Reject' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}
      {problem && (
        <p className="text-xs wrap-anywhere text-destructive" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}
