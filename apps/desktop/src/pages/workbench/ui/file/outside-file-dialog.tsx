import { useRef } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'

interface OutsideFileDialogProps {
  /** The full path of the file; the dialog is open while it has one. */
  path: string | undefined
  onOpen: () => void
  onCancel: () => void
}

/**
 * The question before a file outside the open folders of the workspace
 * opens in a tab (`docs/architecture/files.md`, "Files outside the
 * worktrees"): the full path of the file as plain text, and Open or Cancel.
 * Cancel has the focus first, so a key that the user meant for the terminal
 * opens nothing. Nothing keeps the answer: each new file asks again.
 */
export function OutsideFileDialog({
  path,
  onOpen,
  onCancel,
}: OutsideFileDialogProps) {
  // A long path scrolls, and a scroller can take the focus first.
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <Dialog
      open={path !== undefined}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <DialogContent showCloseButton={false} initialFocus={cancel}>
        <DialogHeader>
          <DialogTitle>Open a file outside the workspace?</DialogTitle>
          <DialogDescription>
            This file is not in an open folder of the workspace. Its tab reads
            and saves only this file.
          </DialogDescription>
        </DialogHeader>
        <p
          dir="ltr"
          className="max-h-32 overflow-y-auto font-mono text-ui wrap-anywhere select-text"
        >
          {path}
        </p>
        <DialogFooter>
          <Button ref={cancel} type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" onClick={onOpen}>
            Open
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
