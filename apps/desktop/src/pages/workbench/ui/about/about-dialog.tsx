import { useEffect, useRef, useState } from 'react'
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
import { ThirdPartyLicenses } from '@/shared/licenses'
import { errorText, useClipboardCopy } from '@/shared/lib'
import {
  aboutQuery,
  aboutRows,
  aboutText,
  type AppAbout,
  type EngineAbout,
} from '../../model/about'

/**
 * About vvorkflow (`docs/architecture/workbench.md`, "Menus"): the version
 * of the app, the engine of the window, the system, the web view, the
 * license with a link to the source of the build, Copy, which copies them as
 * plain text, and Third-party licenses, which opens the notices of the build
 * over the dialog.
 */
export function AboutDialog({
  open,
  origin,
  onClose,
  onClosed,
  read,
  notices,
  engine,
  onOpenLink,
}: {
  open: boolean
  /** The element that gets the focus back when the dialog closes. */
  origin?: HTMLElement
  onClose: () => void
  /**
   * The dialog closed and gave the focus back, so the owner can forget
   * `origin`. Base UI takes the element of `finalFocus` when the popup
   * unmounts, in the render of this call or before it, so a new `origin`
   * cannot change it.
   */
  onClosed?: () => void
  read: () => Promise<AppAbout>
  /** The third-party notices of the build, or `null` for none. */
  notices?: () => Promise<string | null>
  engine?: EngineAbout
  /** Opens the source of the build outside the app, such as in the browser. */
  onOpenLink?: (url: string) => void
}) {
  const app = useQuery({ ...aboutQuery(read), enabled: open })
  const { copied, failed, copy, reset } = useClipboardCopy()
  const ok = useRef<HTMLButtonElement>(null)
  const [licenses, setLicenses] = useState(false)
  useEffect(() => {
    if (!open) reset()
  }, [open, reset])
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setLicenses(false)
        onClose()
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed?.()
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
                  <dd className="select-text">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground select-text">
              {app.data.license}
              <br />
              {app.data.copyright}
              <br />
              <a
                href={app.data.source}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-6 items-center rounded-sm text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                onClick={(event) => {
                  if (!onOpenLink) return
                  event.preventDefault()
                  onOpenLink(app.data.source)
                }}
              >
                Source code of this version
              </a>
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
          {notices && (
            <>
              <Button
                type="button"
                variant="ghost"
                className="me-auto"
                onClick={() => setLicenses(true)}
              >
                Third-party licenses
              </Button>
              <ThirdPartyLicenses
                open={open && licenses}
                onClose={() => setLicenses(false)}
                read={notices}
              />
            </>
          )}
          <p role="status" className="sr-only">
            {copied ? 'Copied to the clipboard' : ''}
          </p>
          {failed && <ErrorMark label="Copy error" message={failed} />}
          <Button
            type="button"
            variant="outline"
            disabled={!app.data}
            onClick={() => {
              if (app.data) copy(aboutText(app.data, engine))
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
