import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { noticesKey } from '@/shared/api'
import { cn, errorText } from '@/shared/lib'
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

/**
 * The third-party licenses of this build (`docs/architecture/workbench.md`,
 * "Menus", and `docs/architecture/android.md`, "Settings"): the
 * notices that `read` gives, read-only in a scroll area. The dialog has a
 * fixed size, so that it keeps its size while it reads. A build without
 * notices, such as a development build, shows a note.
 */
export function ThirdPartyLicenses({
  open,
  onClose,
  read,
  sheet = false,
}: {
  open: boolean
  onClose: () => void
  /** The notices of this build, or `null` for a build without them. */
  read: () => Promise<string | null>
  /** On Android: a sheet of the full height of the window, with touch targets. */
  sheet?: boolean
}) {
  const notices = useQuery({
    queryKey: noticesKey,
    queryFn: read,
    enabled: open,
    staleTime: Infinity,
    retry: false,
  })
  const close = useRef<HTMLButtonElement>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={close}
        className={cn(
          'grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden',
          sheet
            ? 'top-0 left-0 h-full max-h-full w-full max-w-full translate-x-0 translate-y-0 rounded-none border-0 sm:max-w-full'
            : 'h-[min(var(--vv-licenses-dialog-h),calc(100%-2*var(--vv-dialog-inset)))] sm:max-w-3xl',
        )}
      >
        <DialogHeader>
          <DialogTitle className={cn(sheet && 'text-lg')}>
            Third-party licenses
          </DialogTitle>
        </DialogHeader>
        {notices.data ? (
          // A scroll area that takes the focus, so that the keys scroll it.
          <pre
            tabIndex={0}
            role="region"
            aria-label="License texts"
            className="min-h-0 overflow-y-auto rounded-md border border-border bg-background p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground select-text"
          >
            {notices.data}
          </pre>
        ) : notices.error ? (
          <div className="flex items-start gap-1">
            <span>The app could not read the licenses.</span>
            <ErrorMark
              label="Licenses error"
              message={errorText(notices.error)}
            />
          </div>
        ) : (
          <p role="status" className="text-muted-foreground">
            {notices.isSuccess
              ? 'This development build has no third-party notices. A release lists each third-party package with its license.'
              : 'Reading…'}
          </p>
        )}
        <DialogFooter>
          <DialogClose
            render={
              <Button
                ref={close}
                type="button"
                className={cn(sheet && 'h-12 px-6 text-base')}
              />
            }
          >
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
