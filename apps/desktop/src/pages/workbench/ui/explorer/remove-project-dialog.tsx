import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import type { ExplorerRepository } from '../../model/explorer'

/**
 * The question before the removal of a project whose worktrees have
 * terminals: keep them running on the Welcome tab, or end them.
 */
export function RemoveProjectDialog({
  repository,
  onCancel,
  onChoose,
}: {
  /** The project to remove, while the dialog asks. */
  repository?: ExplorerRepository
  onCancel: () => void
  onChoose: (repository: ExplorerRepository, choice: 'keep' | 'end') => void
}) {
  return (
    <Dialog
      open={repository !== undefined}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            Remove {repository?.name} from the workspace?
          </DialogTitle>
          <DialogDescription>
            Keep its terminals running on the Welcome tab or end them. Removing
            the project leaves the folder on disk.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              if (repository) onChoose(repository, 'end')
            }}
          >
            End terminals
          </Button>
          <Button
            onClick={() => {
              if (repository) onChoose(repository, 'keep')
            }}
          >
            Keep running
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
