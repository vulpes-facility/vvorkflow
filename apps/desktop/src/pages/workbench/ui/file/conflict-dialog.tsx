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
  onOverwrite: () => void
  onUseDisk: () => void
  onCancel: () => void
}

/**
 * The question after a save found another version of the file on the disk
 * (`docs/architecture.md`, "Files", "Text", rule 7): write over it, or take
 * it and drop the edits. Cancel keeps the edits unsaved.
 */
export function ConflictDialog({
  open,
  name,
  onOverwrite,
  onUseDisk,
  onCancel,
}: ConflictDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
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
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="outline" onClick={onUseDisk}>
            Use disk version
          </Button>
          <Button type="button" variant="destructive" onClick={onOverwrite}>
            Overwrite
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
