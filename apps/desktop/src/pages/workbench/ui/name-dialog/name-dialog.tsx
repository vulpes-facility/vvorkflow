import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorMark,
  Input,
} from '@/shared/ui'
import { errorText } from '@/shared/lib'

interface NameDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The title, such as `New project`. */
  title: string
  description?: string
  /** A native transfer owns the question until its next state arrives. */
  controlledSubmit?: boolean
  /** The label of the button that does the action, such as `Create`. */
  action: string
  /**
   * The name when the dialog opens, such as the name to change. The part
   * of its last name, after its last `/`, before its last dot is selected.
   */
  initialName?: string
  /** A batch can ask for the next name while the dialog stays open. */
  requestId?: string
  /** Skip a name conflict and continue the remaining items. */
  onSkip?: () => void
  /**
   * Does the action with this name. When it rejects, the dialog stays open
   * and shows the message of the error. The signal aborts when the dialog
   * closes before the answer: the action is then done, but nothing else
   * follows from it.
   */
  onSubmit: (name: string, signal: AbortSignal) => Promise<void>
  /**
   * The element that gets the focus when the dialog closes; by default, the
   * element that had it before.
   */
  finalFocus?: () => HTMLElement | null | undefined
}

/**
 * The dialog that asks for a name: of a new project, of a new file or
 * folder, or the new name of an entry. It starts with the initial name each
 * time it opens, and closes after the action. The engine checks the name;
 * its refusal shows as an error icon next to the name. While the engine
 * works, the name cannot change, so that an answer is always about the name
 * on the screen.
 */
export function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  controlledSubmit,
  action,
  initialName = '',
  requestId,
  onSkip,
  onSubmit,
  finalFocus,
}: NameDialogProps) {
  // Each opening has its own form and its own signal, also when the dialog
  // opens again while the last one still fades out.
  const [opening, setOpening] = useState(() => ({
    open,
    requestId,
    id: 0,
    closed: new AbortController(),
  }))
  if (open && (!opening.open || requestId !== opening.requestId))
    setOpening({
      open,
      requestId,
      id: opening.id + 1,
      closed: new AbortController(),
    })
  if (!open && opening.open) setOpening({ ...opening, open })

  // The signal aborts in the same moment as the close, before the dialog
  // fades out, so that an answer in that time does nothing.
  function close() {
    opening.closed.abort()
    onOpenChange(false)
  }
  // A close that does not come from the dialog itself aborts too.
  useEffect(() => {
    if (!open) opening.closed.abort()
  }, [open, opening])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={finalFocus && (() => finalFocus() ?? true)}
      >
        <NameForm
          key={opening.id}
          title={title}
          description={description}
          action={action}
          initialName={initialName}
          onSkip={onSkip}
          signal={opening.closed.signal}
          onSubmit={onSubmit}
          onDone={controlledSubmit ? undefined : close}
        />
      </DialogContent>
    </Dialog>
  )
}

function NameForm({
  title,
  description,
  action,
  initialName,
  onSkip,
  signal,
  onSubmit,
  onDone,
}: {
  title: string
  description?: string
  action: string
  initialName: string
  onSkip?: () => void
  /** Aborts when this opening of the dialog closes. */
  signal: AbortSignal
  onSubmit: (name: string, signal: AbortSignal) => Promise<void>
  onDone?: () => void
}) {
  const [name, setName] = useState(initialName)
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const field = useId()
  const alert = useId()

  // Each opening mounts a new form. Select the stem of the last name before
  // the first paint and key, without resetting the selection on a return
  // from a menu.
  useLayoutEffect(() => {
    const element = input.current
    if (!element?.value || signal.aborted) return
    element.focus({ preventScroll: true })
    const start = element.value.lastIndexOf('/') + 1
    const dot = element.value.lastIndexOf('.')
    element.setSelectionRange(start, dot > start ? dot : element.value.length)
  }, [signal])

  // An answer that comes after the close is not about the dialog that is
  // open then.
  async function create() {
    setPending(true)
    setError(undefined)
    await Promise.resolve()
      .then(() => onSubmit(name.trim(), signal))
      .then(() => {
        if (!signal.aborted) onDone?.()
      })
      .catch((thrown: unknown) => {
        if (!signal.aborted) setError(errorText(thrown))
      })
      .finally(() => {
        if (!signal.aborted) setPending(false)
      })
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending && !signal.aborted && name.trim()) void create()
      }}
    >
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
        {onSkip && (
          <DialogDescription className="wrap-anywhere">
            {description ?? 'This name is already in use.'} Choose a different
            name, skip this item or cancel the rest.
          </DialogDescription>
        )}
      </DialogHeader>
      <div className="grid gap-1.5">
        <label
          htmlFor={field}
          className="text-xs font-medium text-muted-foreground"
        >
          Name
        </label>
        <div className="flex items-center gap-1">
          <Input
            ref={input}
            id={field}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(undefined)
            }}
            readOnly={pending}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? alert : undefined}
          />
          {error && (
            // The tooltip opens above the icon, so that it does not cover the buttons.
            <ErrorMark
              label="Name error"
              message={error}
              messageId={alert}
              side="top"
            />
          )}
        </div>
      </div>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="ghost" />}>
          Cancel
        </DialogClose>
        {onSkip && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onSkip}
          >
            Skip
          </Button>
        )}
        <Button type="submit" disabled={!name.trim() || pending}>
          {action}
        </Button>
      </DialogFooter>
    </form>
  )
}
