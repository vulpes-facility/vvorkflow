import { useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '@/shared/ui'

/** Keep the question and any error visible until the engine or the app accepts the change. */
export function EngineDialog({
  open,
  title,
  action,
  destructive,
  disabled,
  children,
  onSubmit,
  onClose,
  finalFocus,
}: {
  open: boolean
  title: string
  action: string
  destructive?: boolean
  disabled?: boolean
  children: ReactNode
  onSubmit: () => Promise<void>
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
    if (!open || pending || disabled) return
    submit.current?.focus()
    setPending(true)
    setError(undefined)
    await Promise.resolve()
      .then(() => onSubmit())
      .then(() => close())
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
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
        <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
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
            <p role="alert" className="text-xs wrap-anywhere text-destructive">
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
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              ref={submit}
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={pending || disabled}
              focusableWhenDisabled={pending}
            >
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
