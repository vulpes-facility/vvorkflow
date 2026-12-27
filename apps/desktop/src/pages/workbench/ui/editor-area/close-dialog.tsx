import { useRef, useState } from 'react'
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
import { plural } from '@/shared/lib'

interface CloseDialogProps {
  /** The close that waits for the answer, or none. */
  request: CloseRequest | undefined
  onDone: () => void
}

/** The terminals that a close ends, as a sentence. */
function ending(terminals: string[]): string {
  if (terminals.length === 0) return ''
  return terminals.length === 1
    ? `The terminal ${terminals[0]} ends.`
    : `${terminals.length} terminals end.`
}

/**
 * The question before the editor area closes panels: for unsaved edits,
 * save them, drop them, or keep the panels open; for terminals only, end
 * them or keep them open.
 */
export function CloseDialog({ request, onDone }: CloseDialogProps) {
  const [pending, setPending] = useState(false)
  const titles = request?.titles ?? []
  const terminals = request?.terminals ?? []
  const one = titles.length === 1
  const closing = useRef(false)
  const answer = (choice: 'cancel' | 'discard') => {
    closing.current = choice === 'discard'
    request?.[choice]()
    onDone()
  }

  return (
    <Dialog
      open={request !== undefined}
      onOpenChange={(next) => {
        if (next || pending) return
        answer('cancel')
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={() =>
          (closing.current &&
            document.querySelector<HTMLElement>(
              '.dv-active-group [role="tab"][aria-selected="true"]',
            )) ||
          true
        }
      >
        {titles.length === 0 ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {terminals.length === 1
                  ? `End the terminal ${terminals[0]}?`
                  : `End ${terminals.length} terminals?`}
              </DialogTitle>
              <DialogDescription>
                {terminals.length === 1
                  ? 'Its program stops.'
                  : 'Their programs stop.'}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => answer('cancel')}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => answer('discard')}
              >
                End {plural(terminals.length, 'terminal')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {one
                  ? `Save the changes to ${titles[0]}?`
                  : `Save the changes to ${titles.length} files?`}
              </DialogTitle>
              <DialogDescription>
                Your changes are lost if you do not save them.{' '}
                {ending(terminals)}
              </DialogDescription>
            </DialogHeader>
            {!one && (
              <ul className="list-disc ps-4 text-xs text-muted-foreground">
                {/* Two files can have one name. The list stays as it is
                    while the question shows. */}
                {titles.map((title, index) => (
                  <li key={index}>{title}</li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => answer('cancel')}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => answer('discard')}
              >
                Do not save
              </Button>
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  setPending(true)
                  closing.current = true
                  void request?.save().finally(() => {
                    setPending(false)
                    onDone()
                  })
                }}
              >
                Save
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
