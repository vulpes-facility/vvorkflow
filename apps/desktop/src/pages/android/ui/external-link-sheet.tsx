import { useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/shared/ui'
import { Failure } from './controls'

/** Confirm the same canonical destination that the app core will receive. */
export function ExternalLinkSheet({
  url,
  onOpen,
  onClose,
}: {
  url: string
  onOpen: (url: string) => Promise<void>
  onClose: () => void
}) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<unknown>()
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return null
  }
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password
  )
    return null

  async function open(href: string) {
    setOpening(true)
    try {
      await onOpen(href)
      onClose()
    } catch (e) {
      setError(e)
      setOpening(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(visible) => {
        if (!visible) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-auto bottom-0 max-w-full translate-y-0 rounded-b-none"
      >
        <DialogTitle className="wrap-anywhere">
          Open <bdi>{target.host}</bdi> outside vvorkflow?
        </DialogTitle>
        <DialogDescription
          dir="ltr"
          className="max-h-32 overflow-y-auto font-mono wrap-anywhere select-text"
        >
          {target.href}
        </DialogDescription>
        <div className="flex justify-end gap-2">
          <Button className="h-12" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            className="h-12"
            disabled={opening}
            onClick={() => void open(target.href)}
          >
            Open link
          </Button>
        </div>
        {error != null && <Failure error={error} />}
      </DialogContent>
    </Dialog>
  )
}
