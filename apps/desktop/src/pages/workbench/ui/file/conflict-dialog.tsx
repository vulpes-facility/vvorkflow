import { useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'

interface ConflictDialogProps {
  open: boolean
  /** The name of the file. */
  name: string
  /** Writes over the file. The question stays until the write ends. */
  onOverwrite: () => Promise<unknown>
  onUseDisk: () => void
  onCancel: () => void
}

/**
 * The question after a save found another version of the file on the disk
 * (`docs/architecture.md`, "Files", "Text", rule 7): write over it, or take
 * it and drop the edits. Cancel keeps the edits unsaved. While the overwrite
 * runs, the question stays with its buttons disabled, so that no other
 * answer races it, and a new conflict asks again.
 */
export function ConflictDialog({
  open,
  name,
  onOverwrite,
  onUseDisk,
  onCancel,
}: ConflictDialogProps) {
  const [pending, setPending] = useState(false)
  return (
    <Dialog
      open={open || pending}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{name} changed on the disk</DialogTitle>
          <DialogDescription>
            Another program changed the file after you opened it. Overwrite it
            with your version, or use the version on the disk and drop your
            changes.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onUseDisk}
          >
            Use disk version
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => {
              setPending(true)
              void onOverwrite().finally(() => setPending(false))
            }}
          >
            Overwrite
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
