import { useId, useState } from 'react'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'

interface StopEngineDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The message of the other engine, which tells its terminal sessions. */
  message?: string
  /**
   * Stops the other engine. When it rejects, the dialog stays open and shows
   * the message of the error.
   */
  onStop: () => Promise<void>
}

/**
 * The question before the app stops an engine of another version, which
 * ends its terminal sessions and the programs in them
 * (`docs/architecture.md`, "Engine stop with sessions"). While the engine
 * stops, the dialog does not close, so that the result shows in it.
 */
export function StopEngineDialog({
  open,
  onOpenChange,
  message,
  onStop,
}: StopEngineDialogProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const alert = useId()

  async function stop() {
    setPending(true)
    setError(undefined)
    try {
      await onStop()
      onOpenChange(false)
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) setError(undefined)
        onOpenChange(next)
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Stop the other engine?</DialogTitle>
          <DialogDescription>
            An engine of another version of vvorkflow runs, and this version
            cannot start until it stops. Its terminal sessions end, with the
            programs in them.
          </DialogDescription>
        </DialogHeader>
        {message && (
          <p className="rounded-md bg-muted px-3 py-2 text-xs break-words text-muted-foreground">
            {message}
          </p>
        )}
        {error && (
          <p id={alert} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="ghost" disabled={pending} />}
          >
            Cancel
          </DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            aria-describedby={error ? alert : undefined}
            onClick={() => void stop()}
          >
            {pending ? 'Stopping…' : 'Stop engine'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
