import { useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '@/shared/ui'
import { errorText } from '@/shared/lib'

/**
 * Keep the question and any error visible until the engine or the app
 * accepts the change. With no `action`, the dialog shows its content, such
 * as a list with an action on each row, and only closes: the `problem` of
 * its content shows at the start of the footer, in two lines at most, so
 * the content never moves (`docs/conventions/design.md`, "Shell", item 6).
 */
export function EngineDialog({
  open,
  title,
  action,
  destructive,
  disabled,
  problem,
  children,
  onSubmit,
  onClose,
  finalFocus,
}: {
  open: boolean
  title: string
  action?: string
  destructive?: boolean
  disabled?: boolean
  problem?: string
  children: ReactNode
  onSubmit?: () => Promise<void>
  onClose: () => void
  finalFocus: () => HTMLElement | null
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const submit = useRef<HTMLButtonElement>(null)
  function close() {
    setError(undefined)
    onClose()
  }
  if (!open && error !== undefined) setError(undefined)
  async function apply() {
    if (!open || pending || disabled || !onSubmit) return
    submit.current?.focus()
    setPending(true)
    setError(undefined)
    await Promise.resolve()
      .then(onSubmit)
      .then(() => close())
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setPending(false))
  }
  return (
    <Dialog
      open={open || pending}
      onOpenChange={(next, event) => {
        if (pending) event.cancel()
        else if (!next) close()
      }}
    >
      <DialogContent showCloseButton={false} finalFocus={finalFocus}>
        <DialogTitle>{title}</DialogTitle>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void apply()
          }}
        >
          <fieldset className="grid min-w-0 gap-3" disabled={pending}>
            {children}
          </fieldset>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="items-center">
            {pending && (
              <span
                role="status"
                className="mr-auto text-xs text-muted-foreground"
              >
                Working…
              </span>
            )}
            {!action && (
              // The live region stays in the dialog, so that a screen
              // reader reads each new problem. Its two lines are as high as
              // the button.
              <p
                role="alert"
                className="mr-auto line-clamp-2 min-w-0 flex-1 basis-0 text-xs wrap-anywhere text-destructive"
              >
                {problem}
              </p>
            )}
            <Button
              type="button"
              variant={action ? 'ghost' : 'outline'}
              disabled={pending}
              onClick={close}
            >
              {action ? 'Cancel' : 'Close'}
            </Button>
            {action && (
              <Button
                ref={submit}
                type="submit"
                variant={destructive ? 'destructive' : 'default'}
                disabled={pending || disabled}
                focusableWhenDisabled={pending}
              >
                {action}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
