import { useState, useSyncExternalStore } from 'react'
import type { Notice } from '../../model/notices'
import type { WorkspaceTab } from '../../model/workspace-tabs'
import { hasDraft } from '../../model/workspace-drafts'
import { DraftReview, type Recovery } from './draft-review'

/** The backup still belongs to the original path. Never open it for a copy. */
export function useDraftRecovery(props: Recovery) {
  const { journal, workspace, worktrees } = props
  const missing = useSyncExternalStore(journal.subscribeRecovery, () =>
    journal.missing(workspace?.key),
  )
  const drafts = missing?.filter(hasDraft) ?? []
  const [review, setReview] = useState<WorkspaceTab>()
  const count = drafts.length
  const message = workspace?.missingFolder
    ? count
      ? 'The workspace folder is missing. The backup has unsaved edits.'
      : 'The workspace folder is missing. You can still close its terminals.'
    : drafts.some((draft) => worktrees.includes(draft.worktree))
      ? 'The backup has other unsaved edits.'
      : 'A folder with unsaved edits is unavailable.'
  const notice: Notice | undefined =
    count || workspace?.missingFolder
      ? {
          source: 'Workspace',
          level: count ? 'edits' : 'state',
          tone: 'info',
          message,
          action: count
            ? { label: 'Review drafts', run: () => setReview(drafts[0]) }
            : undefined,
        }
      : undefined
  const current = drafts.find((tab) => tab === review)
  if (review && !current) setReview(undefined)
  const dialog = current && workspace && (
    <DraftReview
      key={JSON.stringify([
        workspace.key,
        current.worktree,
        current.path,
        drafts.indexOf(current),
      ])}
      {...props}
      workspace={workspace}
      tab={current}
      index={drafts.indexOf(current)}
      count={count}
      show={(index) =>
        setReview(index === undefined ? undefined : drafts[index])
      }
    />
  )
  return { notice, dialog }
}
