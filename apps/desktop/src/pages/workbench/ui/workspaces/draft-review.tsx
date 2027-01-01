import { useState } from 'react'
import {
  childPath,
  displayPath,
  errorText,
  relativeName,
  useClipboardCopy,
} from '@/shared/lib'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import type { LooseFileSource } from '../../model/files'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import type { Draft } from '../../model/workspace-drafts'
import type { WorkspaceView } from '../../model/workspace-tabs'

export interface Recovery {
  journal: WorkspaceJournal
  workspace?: WorkspaceView
  loose?: LooseFileSource
  worktrees: readonly string[]
  chooseSavePath?: (name: string) => Promise<string | undefined>
}

export function DraftReview({
  journal,
  workspace,
  tab,
  index,
  count,
  show,
  loose,
  worktrees,
  chooseSavePath,
}: Recovery & {
  workspace: WorkspaceView
  tab: Draft
  index: number
  count: number
  show: (index?: number) => void
}) {
  const { text } = tab.editor.draft
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState<string>()
  const [error, setError] = useState<string>()
  const { copy, copied, failed } = useClipboardCopy()
  const create = loose?.local?.create
  async function saveCopy() {
    if (!chooseSavePath || !loose || !create || pending) return
    setPending(true)
    setError(undefined)
    setSaved(undefined)
    await chooseSavePath(relativeName(tab.path))
      .then(async (path) => {
        if (!path) return
        const file = await create(path, text, worktrees)
        setSaved(displayPath(path))
        await loose.close(file.token)
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setPending(false))
  }
  async function discard() {
    if (pending || !confirm) return
    setPending(true)
    setError(undefined)
    if (await journal.discard(workspace.key, tab)) {
      show(index + 1 < count ? index + 1 : index > 0 ? index - 1 : undefined)
      return
    }
    setPending(false)
    setError('The backup did not update. The draft is still here.')
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || pending) return
        if (confirm) setConfirm(false)
        else show()
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {confirm
              ? 'Discard this draft?'
              : `Recover draft ${index + 1} of ${count}`}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {displayPath(childPath(tab.worktree, tab.path))}
          </DialogDescription>
        </DialogHeader>
        <textarea
          readOnly
          aria-label="Draft text"
          className="h-56 max-h-(--vv-draft-preview-max-h) w-full resize-none rounded-md border border-border bg-editor p-2 font-mono text-ui text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          value={text}
        />
        <p className="text-ui text-muted-foreground">
          {confirm ? (
            'This removes the unsaved edit from the backup. It does not change files on disk.'
          ) : (
            <>
              {!text && 'This edit leaves the file empty. '}
              {tab.reviewOnly || worktrees.includes(tab.worktree)
                ? 'The backup keeps this draft separate from the file. You can save a copy.'
                : 'The backup keeps this draft. Restore the folder, then use File > Open folder… to open it again.'}
            </>
          )}
        </p>
        {saved && (
          <p role="status" className="text-ui wrap-anywhere">
            Saved a copy at {saved}.
          </p>
        )}
        {(error || failed) && (
          <p role="alert" className="text-ui wrap-anywhere text-destructive">
            {error ?? failed}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          {confirm ? (
            <>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => setConfirm(false)}
              >
                Keep draft
              </Button>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() => void discard()}
              >
                Discard draft
              </Button>
            </>
          ) : (
            <>
              {count > 1 && (
                <>
                  <Button
                    variant="ghost"
                    disabled={!index || pending}
                    onClick={() => show(index - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={index + 1 === count || pending}
                    onClick={() => show(index + 1)}
                  >
                    Next
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => setConfirm(true)}
              >
                Discard…
              </Button>
              <Button
                variant="outline"
                disabled={!text || pending}
                onClick={() => copy(text)}
              >
                {copied ? 'Copied' : 'Copy text'}
              </Button>
              {chooseSavePath && create && (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => void saveCopy()}
                >
                  Save a copy…
                </Button>
              )}
              <Button disabled={pending} onClick={() => show()}>
                Close
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
