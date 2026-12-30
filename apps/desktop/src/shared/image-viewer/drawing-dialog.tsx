import { cn } from '@/shared/lib'
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui'
import { ImageViewer } from './image-viewer'

/** A drawing that the app made, such as a diagram of a document. */
export interface Drawing {
  /** The URL of the drawing. */
  url: string
  /** What the drawing is, for its title and assistive technology. */
  name: string
}

/** A drawing in the size of the window, with zoom. */
export function DrawingDialog({
  drawing,
  onClose,
  mac = false,
  sheet = false,
}: {
  /** The drawing; the dialog is open while there is one. */
  drawing?: Drawing
  onClose: () => void
  /** On macOS, take Option with the wheel and WebKit pinch gestures. */
  mac?: boolean
  /** On Android: a sheet of the full window, with touch targets. */
  sheet?: boolean
}) {
  return (
    <Dialog
      open={drawing !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className={cn(
          'grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0',
          sheet
            ? 'top-0 left-0 h-full max-h-full w-full max-w-full translate-x-0 translate-y-0 rounded-none border-0 sm:max-w-full'
            : 'h-full sm:max-w-[calc(100%-2*var(--vv-dialog-inset))]',
        )}
      >
        <DialogTitle className="truncate px-4 py-3 pr-12">
          {drawing?.name}
        </DialogTitle>
        {drawing && (
          <ImageViewer
            src={drawing.url}
            name={drawing.name}
            mac={mac}
            drawing
            touch={sheet}
            onError={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
