import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Laptop, Server, Trash2 } from 'lucide-react'
import { useContext, useId, useState } from 'react'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorMark,
  IconButton,
  Input,
} from '@/shared/ui'
import { CloseGuardContext } from '../../model/close-guard'
import { Pairing } from './pairing'
import type { EngineSource } from '../../model/engines'

interface EnginesDialogProps {
  version?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  source: EngineSource
}

/**
 * The connection manager: the local engine and the remote engines, the one
 * that the app uses, and the form that adds a remote engine. To use another
 * engine waits for the workspace backup, because the app starts again on it.
 */
export function EnginesDialog({
  version,
  open,
  onOpenChange,
  source,
}: EnginesDialogProps) {
  const list = useQuery({ queryKey: ['engines'], queryFn: source.list })
  const queryClient = useQueryClient()
  const guard = useContext(CloseGuardContext)
  const [problem, setProblem] = useState<string>()
  const alert = useId()

  const act = async (action: () => Promise<unknown>) => {
    setProblem(undefined)
    try {
      await action()
      await queryClient.invalidateQueries({ queryKey: ['engines'] })
    } catch (thrown) {
      setProblem(thrown instanceof Error ? thrown.message : String(thrown))
    }
  }
  const pick = (id: string | null) =>
    act(async () => {
      if (guard && !(await guard.confirmAll())) return
      await source.pick(id)
    })

  const current = list.data?.current ?? null
  const rows = [
    { id: null, name: 'Local engine', address: 'This computer' },
    ...(list.data?.engines ?? []),
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Engines</DialogTitle>
          <DialogDescription>
            Switching engines restarts the app. Registered agents can exchange
            mail across workspaces on connected engines.
          </DialogDescription>
        </DialogHeader>
        <ul aria-label="Engines" className="grid gap-1">
          {rows.map((engine) => {
            const Icon = engine.id === null ? Laptop : Server
            return (
              <li
                key={engine.id ?? 'local'}
                className="flex min-h-9 items-center gap-2 rounded-md px-2"
              >
                <Icon
                  className="size-icon-sm shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                  aria-hidden
                />
                <div className="grid min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="truncate">{engine.name}</span>
                    {engine.id === current && (
                      <span className="text-xs text-muted-foreground">
                        {version ? 'v' + version : 'Version unavailable'}
                      </span>
                    )}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {engine.address}
                  </span>
                </div>
                {engine.id === current ? (
                  <span className="text-xs text-muted-foreground">In use</span>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Use ${engine.name}`}
                    onClick={() => void pick(engine.id)}
                  >
                    Use
                  </Button>
                )}
                {engine.id !== null && engine.id !== current && (
                  <IconButton
                    icon={Trash2}
                    label={`Remove ${engine.name}`}
                    onClick={() => {
                      const { id } = engine
                      void act(() => source.remove(id))
                    }}
                  />
                )}
              </li>
            )
          })}
        </ul>
        {problem && (
          <p id={alert} role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        )}
        <AddEngineForm
          certificate={source.certificate}
          access={source.access}
          onAdd={async (name, address, token) => {
            await source.add(name, address, token)
            await queryClient.invalidateQueries({ queryKey: ['engines'] })
          }}
        />
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" />}>
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The form that adds a remote engine; its refusal shows next to the button. */
function AddEngineForm({
  onAdd,
  certificate,
  access,
}: {
  access: EngineSource['access']
  certificate: EngineSource['certificate']
  onAdd: (name: string, address: string, token: string) => Promise<void>
}) {
  const [values, setValues] = useState({ name: '', address: '', token: '' })
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const heading = useId()
  const alert = useId()
  const ids = { name: useId(), address: useId(), token: useId() }
  const [manual, setManual] = useState(false)
  const [pairing, setPairing] = useState(false)
  const raw = values.address.trim()
  const direct =
    raw.startsWith('wss://') ||
    /^((?!127\.)[0-9.]+|\[(?!::1\])[0-9a-fA-F:]+\]):\d+$/.test(raw)
  const usePairing = !!access && direct && !manual
  const [local, setLocal] = useState<string>()
  const fields = [
    { key: 'name', label: 'Name', type: 'text', placeholder: 'Build box' },
    {
      key: 'address',
      label: 'Address',
      type: 'text',
      placeholder: '127.0.0.1:7878',
    },
    {
      key: 'token',
      label: direct ? 'Remote device certificate' : 'Token',
      type: direct ? 'text' : 'password',
      placeholder: direct ? 'Paste the verified public certificate' : '',
    },
  ] as const

  async function add() {
    setPending(true)
    setError(undefined)
    try {
      await onAdd(
        values.name.trim(),
        direct && !raw.startsWith('wss://') ? 'wss://' + raw : raw,
        values.token,
      )
      setValues({ name: '', address: '', token: '' })
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setPending(false)
    }
  }

  const complete = fields.every(({ key }) => values[key].trim() !== '')
  return (
    <form
      aria-labelledby={heading}
      className="grid gap-3 border-t border-hairline pt-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending && !usePairing && complete) void add()
      }}
    >
      <h3 id={heading} className="text-xs font-medium">
        Add a remote engine
      </h3>
      <p className="text-xs text-muted-foreground">
        Use wss://100.64.0.2:7879 for a direct connection or 127.0.0.1:7878 for
        a local forward.
      </p>
      {fields
        .filter((f) => f.key !== 'token' || !usePairing)
        .map(({ key, label, type, placeholder }) => (
          <div key={key} className="grid gap-1.5">
            <label
              htmlFor={ids[key]}
              className="text-xs font-medium text-muted-foreground"
            >
              {label}
            </label>
            <Input
              id={ids[key]}
              type={type}
              value={values[key]}
              placeholder={placeholder || undefined}
              onChange={(event) => {
                const value = event.target.value
                if (key === 'address') {
                  setManual(false)
                  setLocal(undefined)
                }
                setValues((current) => ({
                  ...current,
                  ...(key === 'address' ? { token: '' } : {}),
                  [key]: value,
                }))
                setError(undefined)
              }}
              readOnly={pending || pairing}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              // The refusal names the field that is wrong; each field points
              // to it, and none is marked invalid, because the app core does
              // not tell which one.
              aria-describedby={error ? alert : undefined}
            />
          </div>
        ))}
      {access && direct && (
        <>
          {usePairing && (
            <>
              <p className="text-xs text-muted-foreground">
                On the remote device, open Settings → Engine and select Allow
                pairing.
              </p>
              <Pairing
                access={access}
                target={{ name: values.name.trim(), address: raw }}
                disabled={!values.name.trim() || pending}
                onBusy={setPairing}
                onPaired={() => setValues({ name: '', address: '', token: '' })}
              />
            </>
          )}
          {!pairing && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setManual(!manual)
                setValues({ ...values, token: '' })
                setError(undefined)
              }}
            >
              {manual ? 'Pair with a code' : 'Enter a certificate manually'}
            </Button>
          )}
        </>
      )}
      {direct && !usePairing && (
        <div className="grid gap-1.5">
          <p className="text-xs text-muted-foreground">
            Add this computer’s public certificate to trusted.json on the remote
            engine. Get its certificate with vvorkflow-server device.
          </p>
          {local ? (
            <Input
              aria-label="This computer’s public certificate"
              readOnly
              value={local}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => {
                setPending(true)
                setError(undefined)
                void certificate()
                  .then(setLocal)
                  .catch((e: unknown) =>
                    setError(e instanceof Error ? e.message : String(e)),
                  )
                  .finally(() => setPending(false))
              }}
            >
              Show this computer’s certificate
            </Button>
          )}
        </div>
      )}
      {!usePairing && (
        <div className="flex items-center justify-end gap-1">
          {error && (
            <ErrorMark
              label="Engine error"
              message={error}
              messageId={alert}
              side="top"
            />
          )}
          <Button
            type="submit"
            variant="secondary"
            disabled={!complete || pending}
          >
            Add
          </Button>
        </div>
      )}
    </form>
  )
}
