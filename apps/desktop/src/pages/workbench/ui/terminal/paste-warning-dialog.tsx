import { useId, useMemo, useRef } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import type { PasteWarningRequest } from './terminal-bindings'

const questions = {
  lines: {
    title: 'Paste more than one line?',
    description: 'A shell can run each line of the text as a command.',
  },
  large: {
    title: 'Paste a large text?',
    description: 'The text is longer than 5 KiB.',
  },
}

/**
 * The question before a paste that Windows Terminal warns about
 * (docs/architecture/terminals.md, "Paste warnings"): its reason, the start
 * of a text of more than one line, and Paste, which has the focus as the
 * default button of Windows Terminal does, and Cancel. Escape cancels, and
 * the focus goes back to the terminal when the dialog closes.
 */
export function PasteWarningDialog({
  request,
  open,
  onAnswer,
  onClosed,
}: {
  request: PasteWarningRequest
  open: boolean
  onAnswer: (paste: boolean) => void
  /** The close of the dialog completes. */
  onClosed: () => void
}) {
  const paste = useRef<HTMLButtonElement>(null)
  // The queue can close the question with no press in it, so give the
  // focus back to the terminal in each case, with a ref and not a function
  // of the last press. A press outside a modal dialog is on its backdrop.
  const terminal = useMemo(() => ({ current: request.target }), [request])
  const previewLabel = useId()
  const { title, description } = questions[request.warning]
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onAnswer(false)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed()
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={paste}
        finalFocus={terminal}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {request.warning === 'lines' && (
          <div className="grid gap-1">
            <p id={previewLabel} className="text-xs text-muted-foreground">
              Start of the text
            </p>
            <pre
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The preview scrolls inside itself, and the keyboard can reach it (SC 2.1.1).
              tabIndex={0}
              aria-labelledby={previewLabel}
              className="max-h-24 overflow-auto rounded-md border border-border bg-editor p-2 font-mono text-xs break-all whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {request.preview}
            </pre>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button ref={paste} type="button" onClick={() => onAnswer(true)}>
            Paste
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
