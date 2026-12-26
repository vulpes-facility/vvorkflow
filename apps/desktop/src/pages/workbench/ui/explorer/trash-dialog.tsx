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
import { errorText } from '@/shared/lib'

interface TrashDialogProps {
  /** One name or the relative paths of a batch. */
  names: string[] | undefined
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
  names,
  onConfirm,
  onDone,
  finalFocus,
}: TrashDialogProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const alert = useId()

  return (
    <Dialog
      open={!!names?.length}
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
          <DialogTitle className="break-all">
            Move{' '}
            {names && names.length > 1 ? `${names.length} items` : names?.[0]}{' '}
            to the trash?
          </DialogTitle>
          <DialogDescription>
            {names && names.length > 1 && (
              <span className="mb-2 block break-all">
                {names.slice(0, 3).join(', ')}
                {names.length > 3 && ` and ${names.length - 3} more`}
              </span>
            )}
            You can restore{' '}
            {names && names.length > 1 ? 'these items' : 'this item'} from the
            trash on the computer that runs the engine.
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
                  setError(errorText(thrown))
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
