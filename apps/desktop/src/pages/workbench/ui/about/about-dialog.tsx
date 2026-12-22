import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorMark,
} from '@/shared/ui'
import { errorText } from '@/shared/lib'
import {
  aboutQuery,
  aboutRows,
  aboutText,
  type AppAbout,
  type EngineAbout,
} from '../../model/about'

/**
 * About vvorkflow (`docs/architecture/workbench.md`, "Menus"): the version
 * of the app, the engine of the window, the system, the web view and the
 * license, and Copy, which copies them as plain text.
 */
export function AboutDialog({
  open,
  origin,
  onClose,
  read,
  engine,
}: {
  open: boolean
  /** The element that gets the focus back when the dialog closes. */
  origin?: HTMLElement
  onClose: () => void
  read: () => Promise<AppAbout>
  engine?: EngineAbout
}) {
  const app = useQuery({ ...aboutQuery(read), enabled: open })
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState<string>()
  const ok = useRef<HTMLButtonElement>(null)
  if (!open && (copied || failed)) {
    setCopied(false)
    setFailed(undefined)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={ok}
        finalFocus={() => (origin?.isConnected ? origin : true)}
      >
        <DialogHeader>
          <DialogTitle>About vvorkflow</DialogTitle>
        </DialogHeader>
        {app.data ? (
          <>
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
              {aboutRows(app.data, engine).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="wrap-anywhere select-text">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground select-text">
              {app.data.license}
              <br />
              {app.data.copyright}
            </p>
          </>
        ) : app.error ? (
          <div className="flex items-center gap-1">
            <span>The app could not read its facts.</span>
            <ErrorMark label="About error" message={errorText(app.error)} />
          </div>
        ) : (
          <p role="status" className="text-muted-foreground">
            Reading…
          </p>
        )}
        <DialogFooter className="items-center">
          <p role="status" className="sr-only">
            {copied ? 'Copied to the clipboard' : ''}
          </p>
          {failed && <ErrorMark label="Copy error" message={failed} />}
          <Button
            type="button"
            variant="outline"
            disabled={!app.data}
            onClick={() => {
              if (!app.data) return
              setFailed(undefined)
              navigator.clipboard.writeText(aboutText(app.data, engine)).then(
                () => setCopied(true),
                (error: unknown) => setFailed(errorText(error)),
              )
            }}
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            Copy
          </Button>
          <DialogClose render={<Button ref={ok} type="button" />}>
            OK
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
