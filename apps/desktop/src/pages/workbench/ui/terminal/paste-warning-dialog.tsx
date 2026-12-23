import { useId, useRef } from 'react'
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
 * the focus goes back to the terminal.
 */
export function PasteWarningDialog({
  request,
  onAnswer,
}: {
  request: PasteWarningRequest
  onAnswer: (paste: boolean) => void
}) {
  const paste = useRef<HTMLButtonElement>(null)
  const previewLabel = useId()
  const { title, description } = questions[request.warning]
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onAnswer(false)
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={paste}
        finalFocus={() => request.target}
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
            {/* A region that scrolls takes the focus, for the keyboard. */}
            <pre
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
