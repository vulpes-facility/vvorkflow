import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Laptop, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { draftWarning } from '@/shared/lib'
import { Button, Input, LogoMark } from '@/shared/ui'
import {
  computers,
  connect,
  decide,
  draftCount,
  forget,
  pair,
  type Connection,
  type Computer,
} from '../api/computers'
import { useSystemBack } from '../model/back'
import { Failure, IconAction, Note, Row } from './controls'
import { AboutRow } from './about-row'
import { SettingsButton, type OpenSettings } from './settings'
import { UpdateNotice } from './update-notice'

const queryKey = ['computers']
export function Computers({
  opened,
  openSettings,
}: {
  opened: (connection: Connection) => void
  openSettings: OpenSettings
}) {
  const cache = useQueryClient()
  const saved = useQuery({ queryKey, queryFn: computers })
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Computer>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [code, setCode] = useState<string>()
  const [confirmed, setConfirmed] = useState(false)
  const [licenses, setLicenses] = useState(false)
  const attempt = useRef<string | undefined>(undefined)
  const form = adding || saved.data?.length === 0
  // Forgetting a PC also deletes its local drafts: count them for the question.
  const drafts = useQuery({
    queryKey: ['pc-drafts', removing?.id],
    queryFn: () => draftCount(removing!.id),
    enabled: !!removing,
    gcTime: 0,
    retry: false,
  })
  const warning =
    removing && !drafts.isPending
      ? draftWarning(drafts.isError ? null : drafts.data, 'PC')
      : undefined

  function cancel() {
    const id = attempt.current
    if (id) {
      attempt.current = undefined
      void decide(id, false).catch(() => {})
      setBusy(false)
      setCode(undefined)
      setConfirmed(false)
    } else {
      setAdding(false)
      setRemoving(undefined)
    }
    setError(undefined)
  }
  // One Back closes the top layer: the sheet of the licenses, then the
  // pairing, the form or the question before Forget PC.
  useSystemBack(
    licenses
      ? () => setLicenses(false)
      : adding || removing || (busy && form)
        ? cancel
        : undefined,
  )

  async function open(pc: Computer) {
    setBusy(true)
    setError(undefined)
    await Promise.resolve()
      .then(() => connect(pc))
      .then(opened)
      .catch((reason: unknown) => setError(reason))
      .finally(() => setBusy(false))
  }
  async function start() {
    if (busy || attempt.current) return
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    attempt.current = id
    setError(undefined)
    setBusy(true)
    const label = name.trim() || address.trim().replace(/^wss:\/\//, '')
    try {
      const pc = await pair(id, label, address.trim(), (value) => {
        if (attempt.current === id) setCode(value)
      })
      void cache.invalidateQueries({ queryKey })
      if (attempt.current !== id) return
      attempt.current = undefined
      setCode(undefined)
      setConfirmed(false)
      setAdding(false)
      setName('')
      setAddress('')
      await open(pc)
    } catch (reason) {
      if (attempt.current !== id) return
      cancel()
      setError(reason)
    }
  }

  async function approve() {
    const id = attempt.current
    if (!id || !code || confirmed) return
    setConfirmed(true)
    try {
      await decide(id, true)
    } catch (reason) {
      if (attempt.current !== id) return
      cancel()
      setError(reason)
    }
  }
  async function remove() {
    if (!removing || busy || drafts.isPending) return
    setBusy(true)
    setError(undefined)
    const { id } = removing
    await Promise.resolve()
      .then(() => forget(id))
      .then(() => {
        setRemoving(undefined)
        return saved.refetch()
      })
      .catch((reason: unknown) => {
        // Some backups can be gone: show the new count with the error.
        void drafts.refetch()
        setError(reason)
      })
      .finally(() => setBusy(false))
  }

  return (
    <main className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex min-h-full w-full max-w-lg flex-col p-6">
        <div className="flex items-center gap-2 font-semibold">
          <LogoMark className="size-8" />
          <span className="flex-1 text-lg tracking-tight">vvorkflow</span>
          <SettingsButton open={openSettings} disabled={busy} />
        </div>
        {saved.isPending ? (
          <Note>Loading saved PCs…</Note>
        ) : saved.error ? (
          <Failure error={saved.error} retry={() => void saved.refetch()} />
        ) : code ? (
          <section className="my-auto grid gap-5 py-8">
            <h1 className="text-2xl font-semibold tracking-tight">
              Compare codes
            </h1>
            <p className="text-lg text-muted-foreground">
              Check all eight digits on {name || address}. Confirm on both
              devices within 90 seconds.
            </p>
            <p className="rounded-xl border border-hairline bg-secondary py-6 text-center font-mono text-2xl font-semibold tracking-widest tabular-nums">
              {code}
            </p>
            <p className="text-sm text-muted-foreground">
              On the PC, select Read files. To edit files or open a shell, also
              allow Change files or Run terminals.
            </p>
            {confirmed ? (
              <p role="status">Waiting for PC approval…</p>
            ) : (
              <Button className="h-12 text-lg" onClick={() => void approve()}>
                Codes match
              </Button>
            )}
            <Button variant="outline" className="h-12 text-lg" onClick={cancel}>
              {confirmed ? 'Cancel' : 'Reject'}
            </Button>
          </section>
        ) : form ? (
          <form
            className="my-auto flex flex-col gap-5 py-8"
            onSubmit={(e) => {
              e.preventDefault()
              void start()
            }}
          >
            <div className="grid gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">
                Connect to a PC
              </h1>
              <p className="text-lg text-muted-foreground">
                On your PC, open Settings → Engine, turn on Remote connections
                and select Allow pairing.
              </p>
            </div>
            <label className="grid gap-2 text-sm font-medium">
              PC address
              <Input
                required
                placeholder="build-box:7879"
                className="h-12 px-3 text-lg"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
              />
            </label>
            <label className="grid gap-2 text-sm font-medium">
              PC name (optional)
              <Input
                maxLength={64}
                className="h-12 px-3 text-lg"
                placeholder="Work laptop"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </label>
            {error != null && <Failure error={error} />}
            <Button
              type="submit"
              className="h-12 gap-2 text-lg"
              disabled={busy}
            >
              {busy ? 'Connecting…' : 'Pair with PC'}
              <ArrowRight className="size-5" />
            </Button>
            {(adding || busy) && (
              <Button
                type="button"
                variant="ghost"
                className="h-12"
                onClick={cancel}
              >
                Cancel
              </Button>
            )}
          </form>
        ) : (
          <section className="mt-8 grid gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">Your PCs</h1>
            <div className="-mx-4 divide-y divide-hairline">
              {saved.data?.map((pc) => (
                <div key={pc.id} className="flex items-center">
                  <Row
                    title={pc.name}
                    icon={Laptop}
                    detail={pc.address}
                    disabled={busy || !!removing}
                    action={() => void open(pc)}
                  />
                  <IconAction
                    label={'Forget ' + pc.name}
                    icon={Trash2}
                    action={() => setRemoving(pc)}
                    disabled={busy || !!removing}
                  />
                </div>
              ))}
            </div>
            {removing ? (
              <div className="grid gap-3 rounded-lg border border-hairline p-4">
                <h2 className="text-lg font-semibold">
                  Forget {removing.name}?
                </h2>
                <p className="text-sm text-muted-foreground">
                  Remove this device in Settings → Engine on the PC to revoke
                  access or pair again.
                </p>
                {warning && <p className="text-sm font-medium">{warning}</p>}
                <div className="flex justify-end gap-2">
                  <Button className="h-12" variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                  <Button
                    className="h-12"
                    variant="destructive"
                    onClick={() => void remove()}
                    disabled={busy || drafts.isPending}
                  >
                    Forget PC
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                className="h-12 gap-2 text-lg"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setError(undefined)
                  setAdding(true)
                }}
              >
                <Plus />
                Pair another PC
              </Button>
            )}
            {busy && !removing && <Note>Connecting…</Note>}
            {error != null && <Failure error={error} />}
          </section>
        )}
        <UpdateNotice failure={error} />
        <AboutRow open={licenses} setOpen={setLicenses} />
      </div>
    </main>
  )
}
