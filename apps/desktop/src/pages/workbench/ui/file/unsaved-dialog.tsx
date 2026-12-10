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
import type { CloseRequest } from '../../model/close-guard'

interface UnsavedDialogProps {
  /** The close that waits for the answer, or none. */
  request: CloseRequest | undefined
  onDone: () => void
}

/**
 * The question before the editor area closes panels with unsaved edits:
 * save them, drop them, or keep the panels open.
 */
export function UnsavedDialog({ request, onDone }: UnsavedDialogProps) {
  const [pending, setPending] = useState(false)
  const titles = request?.titles ?? []
  const one = titles.length === 1

  return (
    <Dialog
      open={request !== undefined}
      onOpenChange={(next) => {
        if (next || pending) return
        request?.cancel()
        onDone()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {one
              ? `Save the changes to ${titles[0]}?`
              : `Save the changes to ${titles.length} files?`}
          </DialogTitle>
          <DialogDescription>
            Your changes are lost if you do not save them.
          </DialogDescription>
        </DialogHeader>
        {!one && (
          <ul className="list-inside list-disc text-xs text-muted-foreground">
            {titles.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              request?.cancel()
              onDone()
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              request?.discard()
              onDone()
            }}
          >
            Do not save
          </Button>
          <Button
            type="button"
            disabled={pending}
            onClick={() => {
              setPending(true)
              void request?.save().finally(() => {
                setPending(false)
                onDone()
              })
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
