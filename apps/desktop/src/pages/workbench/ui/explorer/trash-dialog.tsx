import { useId, useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'

interface TrashDialogProps {
  /** The name of the entry, or none when the dialog is closed. */
  name: string | undefined
  /** Moves the entry to the trash. When it rejects, the dialog shows why. */
  onConfirm: () => Promise<void>
  onDone: () => void
  /** The element that gets the focus when the dialog closes. */
  finalFocus?: () => HTMLElement | null | undefined
}

/**
 * The question before an entry moves to the trash of the machine of the
 * engine. While the engine works, the dialog does not close, so that its
 * answer shows in it.
 */
export function TrashDialog({
  name,
  onConfirm,
  onDone,
  finalFocus,
}: TrashDialogProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const alert = useId()

  return (
    <Dialog
      open={name !== undefined}
      onOpenChange={(next) => {
        if (next || pending) return
        setError(undefined)
        onDone()
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={finalFocus && (() => finalFocus() ?? true)}
      >
        <DialogHeader>
          <DialogTitle>Move {name} to the trash?</DialogTitle>
          <DialogDescription>
            You can get it back from the trash of the machine of the engine.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p id={alert} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setError(undefined)
              onDone()
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            aria-describedby={error ? alert : undefined}
            onClick={() => {
              setPending(true)
              setError(undefined)
              onConfirm().then(
                () => {
                  setPending(false)
                  onDone()
                },
                (thrown: unknown) => {
                  setPending(false)
                  setError(
                    thrown instanceof Error ? thrown.message : String(thrown),
                  )
                },
              )
            }}
          >
            Move to trash
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
