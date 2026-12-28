import { useQuery } from '@tanstack/react-query'
import { useState, useRef, useEffect } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/shared/ui'
import { usePorts, type CopyTarget } from '../model/ports'
import { copyQuery } from '../model/queries'
import { Failure } from './controls'
import { relativeName, useActiveEngine } from '@/shared/lib'

/** A tap on the row still opens the editor. Only this action exports bytes. */
export function FileCopySheet({
  target,
  offline,
  onClose,
}: {
  target: CopyTarget
  offline: boolean
  onClose: () => void
}) {
  const ports = usePorts()
  const { copies } = ports
  const active = useRef<string | undefined>(undefined)
  useEffect(
    () => () => {
      if (active.current) {
        void copies.cancel(active.current).catch(() => {})
        active.current = undefined
      }
    },
    [copies],
  )
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<unknown>()
  const check = useQuery({
    ...copyQuery(ports, useActiveEngine(), target),
    enabled: !offline,
  })
  async function open() {
    if (active.current) return
    const attempt = crypto.getRandomValues(new Uint32Array(4)).join('-')
    active.current = attempt
    setOpening(true)
    setError(undefined)
    try {
      await copies.open(target, attempt)
      if (active.current !== attempt) return
      active.current = undefined
      onClose()
    } catch (e) {
      if (active.current !== attempt) return
      active.current = undefined
      setError(e)
      setOpening(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(visible) => {
        if (!visible) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-auto bottom-0 max-h-full max-w-full translate-y-0 overflow-y-auto rounded-b-none"
      >
        <DialogTitle>Open a copy in another app?</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          Android will share a read-only copy of{' '}
          <bdi>{relativeName(target.path)}</bdi> from the PC. Unsaved edits stay
          in vvorkflow.
        </DialogDescription>
        {offline ? (
          <Failure error="Reconnect to the PC to open a copy." />
        ) : check.error ? (
          <Failure error={check.error} />
        ) : (
          error != null && <Failure error={error} />
        )}
        <div className="flex justify-end gap-2">
          <Button className="h-12" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            className="h-12"
            disabled={
              opening || offline || !check.isSuccess || check.isFetching
            }
            onClick={() => void open()}
          >
            {opening
              ? 'Opening…'
              : check.isFetching
                ? 'Checking…'
                : 'Open copy'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
