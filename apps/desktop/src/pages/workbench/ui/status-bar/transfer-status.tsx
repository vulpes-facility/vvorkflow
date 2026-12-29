import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  LastFocus,
} from '@/shared/ui'
import type { Notice } from '../../model/notices'
import {
  progressText,
  watchTransfers,
  type TransferAnswer,
  type TransferProgress,
  type TransferSource,
} from '../../model/remote-transfers'
import { NameDialog } from '../name-dialog/name-dialog'
import { StatusBar } from './status-bar'

interface Props extends Omit<
  ComponentProps<typeof StatusBar>,
  'notice' | 'transfer'
> {
  source?: TransferSource
  notice?: Notice
  chord?: Notice
  onFailure: (error: unknown) => void
}

/** Keep progress renders in the bar. Only one status read can run at a
 * time, and a later signal always gets a fresh read after it. */
export function TransferStatus({
  source,
  notice,
  chord,
  onFailure,
  ...bar
}: Props) {
  const [active, show] = useState<TransferProgress | null>(null)
  const [announcement, announce] = useState('')
  const origin = useRef(new LastFocus<HTMLElement>())
  const finalFocus = () => {
    const control = origin.current.recall()
    return control?.isConnected ? control : null
  }
  const failed = useEffectEvent(onFailure)
  useEffect(() => {
    if (!source) return
    let last = 0
    let id: string | undefined
    let asking = false
    return watchTransfers(
      source,
      (next) => {
        // A native question has no dialog trigger. Remember the user's
        // current control before the name field takes focus on mount.
        if (next?.question && !asking) {
          const focused = document.activeElement
          if (focused instanceof HTMLElement) origin.current.remember(focused)
          else origin.current.forget()
        }
        asking = !!next?.question
        show(next)
        if (!next || next.id !== id || Date.now() - last >= 3000) {
          announce(next ? progressText(next) : '')
          last = Date.now()
          id = next?.id
        }
      },
      (error) => failed(error),
    )
  }, [source])

  const current = source && active
  const transfer: Notice | undefined =
    current && source
      ? {
          source: 'Files',
          level: 'action',
          tone: 'info',
          busy: true,
          message: progressText(current),
          announcement,
          action: {
            label: 'Cancel',
            run: () => void source.cancel(current.id).catch(onFailure),
          },
        }
      : undefined
  const priority = chord ?? (notice?.level === 'edits' ? notice : undefined)
  const question = current?.question
  const answer = (choice: TransferAnswer) => {
    if (!source || !current || !question) return Promise.resolve()
    return source.answer(current.id, question.key, choice)
  }
  const respond = (choice: TransferAnswer) =>
    void answer(choice).catch(onFailure)
  const cancel = (open: boolean) => {
    if (!open) respond({ kind: 'cancel' })
  }
  const action = current?.direction === 'download' ? 'Download' : 'Upload'
  return (
    <>
      <StatusBar
        {...bar}
        notice={priority ?? transfer ?? notice}
        transfer={priority ? transfer : undefined}
      />
      <NameDialog
        open={!!question && !question.expired}
        controlledSubmit
        requestId={question?.key}
        onOpenChange={cancel}
        finalFocus={finalFocus}
        title={`${action} ${question?.name ?? ''} as`}
        description={question?.reason}
        action={action}
        initialName={question?.suggestion}
        onSubmit={(name) => answer({ kind: 'rename', name })}
        onSkip={() => respond({ kind: 'skip' })}
      />
      <Dialog open={!!question?.expired} onOpenChange={cancel}>
        <DialogContent
          showCloseButton={false}
          finalFocus={() => finalFocus() ?? true}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              Upload {question?.name} again?
            </DialogTitle>
            <DialogDescription>{question?.reason}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => respond({ kind: 'cancel' })}>
              Cancel
            </Button>
            <Button variant="outline" onClick={() => respond({ kind: 'skip' })}>
              Skip
            </Button>
            <Button onClick={() => respond({ kind: 'retry' })}>Retry</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
