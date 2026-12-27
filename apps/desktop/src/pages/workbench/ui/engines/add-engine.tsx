import { useId, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button, Input } from '@/shared/ui'
import type { EngineSource } from '../../model/engines'
import { Pairing } from './pairing'
import { errorText } from '@/shared/lib'

export type Method = 'pair' | 'certificate' | 'token'

/** Choose the method explicitly. Editing an address must never submit a
 * credential for a different host or change how the app authenticates. */
export function AddEngine({
  source,
  method,
  back,
  done,
}: {
  source: EngineSource
  method: Method
  back: () => void
  done: () => void
}) {
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [credential, setCredential] = useState('')
  const [local, setLocal] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const alert = useId()
  const raw = address.trim()
  const complete = !!(name.trim() && raw)
  const token = method === 'token'
  const pairing = method === 'pair'
  async function submit(showCertificate = false) {
    if (busy || pairing) return
    setBusy(true)
    setProblem(undefined)
    const work = async () => {
      if (showCertificate) {
        setLocal(await source.certificate())
        return
      }
      if (token && raw.startsWith('wss://')) {
        throw new Error('Use a local forward for a token.')
      }
      await source.add(
        name.trim(),
        token || raw.startsWith('wss://') ? raw : 'wss://' + raw,
        credential.trim(),
      )
      done()
    }
    await work()
      .catch((reason: unknown) => setProblem(errorText(reason)))
      .finally(() => setBusy(false))
  }
  return (
    <>
      <div className="grid min-w-0 gap-1">
        <h3 className="font-medium">
          {pairing
            ? 'Pair a device'
            : token
              ? 'Local forward'
              : 'Device certificate'}
        </h3>
        <p className="text-xs text-muted-foreground">
          {pairing
            ? 'On the other computer, open Settings → Engine and select Allow pairing. Enter its connection address here.'
            : token
              ? 'Enter the loopback address of your local forward and the engine token.'
              : 'Add this computer’s public certificate to trusted.json on the remote engine. Verify its public certificate before adding it here.'}
        </p>
      </div>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!pairing && complete && credential.trim()) void submit()
        }}
      >
        <label className="grid min-w-0 gap-1 text-xs font-medium">
          Name
          <Input
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- The dialog moves the focus to its first field when it opens.
            autoFocus
            placeholder="Build box"
            value={name}
            readOnly={busy}
            autoComplete="off"
            maxLength={64}
            onChange={(e) => {
              setName(e.target.value)
              setProblem(undefined)
            }}
          />
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-medium">
          Address
          <Input
            placeholder={token ? '127.0.0.1:7878' : 'wss://build-box:7879'}
            value={address}
            readOnly={busy}
            spellCheck={false}
            autoComplete="off"
            aria-describedby={problem ? alert : undefined}
            onChange={(e) => {
              setAddress(e.target.value)
              setCredential('')
              setProblem(undefined)
            }}
          />
        </label>
        {method === 'certificate' &&
          (local ? (
            <label className="grid min-w-0 gap-1 text-xs font-medium">
              This computer’s public certificate
              <Input
                value={local}
                readOnly
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
              />
            </label>
          ) : (
            <Button
              className="h-auto min-h-8 whitespace-normal"
              variant="outline"
              size="sm"
              type="button"
              disabled={busy}
              onClick={() => void submit(true)}
            >
              Show this computer’s certificate
            </Button>
          ))}
        {!pairing && (
          <label className="grid min-w-0 gap-1 text-xs font-medium">
            {token ? 'Token' : 'Remote device certificate'}
            <Input
              type={token ? 'password' : 'text'}
              autoComplete="off"
              readOnly={busy}
              value={credential}
              onChange={(e) => {
                setCredential(e.target.value)
                setProblem(undefined)
              }}
              spellCheck={false}
            />
          </label>
        )}
        {problem && (
          <p
            role="alert"
            id={alert}
            className="text-xs wrap-anywhere text-destructive"
          >
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-start justify-between gap-2">
          {!busy && (
            <Button variant="ghost" size="sm" type="button" onClick={back}>
              <ArrowLeft aria-hidden />
              Back
            </Button>
          )}
          {pairing && source.access ? (
            <Pairing
              access={source.access}
              target={{ name: name.trim(), address: raw }}
              disabled={!complete}
              onBusy={setBusy}
              onPaired={done}
            />
          ) : (
            <Button
              type="submit"
              size="sm"
              disabled={busy || !complete || !credential.trim()}
            >
              Add
            </Button>
          )}
        </div>
      </form>
    </>
  )
}
