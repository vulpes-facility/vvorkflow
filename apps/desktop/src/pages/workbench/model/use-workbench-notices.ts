import { useCallback, useLayoutEffect, useState } from 'react'
import { errorText } from '@/shared/lib'
import { NoticeHistory, type Notice, type NoticeSource } from './notices'
import type { WorkspaceJournal } from './workspace-journal'

/**
 * The notices of the window that a result of the window leaves: a backup of
 * the workspace that `journal` did not write, the error of the last action,
 * the result of the last drop of files from the system, and the last action
 * of an agent. `history` keeps each one for the notifications.
 */
export function useWorkbenchNotices(journal: WorkspaceJournal) {
  const [history] = useState(() => new NoticeHistory())
  const [backupError, setBackupError] = useState<Notice>()
  const [actionError, setActionError] = useState<Notice>()
  const reportError = useCallback(
    (source: NoticeSource, reason: unknown) => {
      setActionError(
        history.add({
          source,
          message: errorText(reason),
          level: 'action',
          dismiss: () => setActionError(undefined),
        }),
      )
    },
    [history],
  )
  const [dropNotice, setDropNotice] = useState<Notice>()
  const reportDrop = useCallback(
    (notice?: Notice) => {
      setDropNotice(notice && history.add(notice))
    },
    [history],
  )
  // The last action of an agent, until the user shows or dismisses its tab.
  const [agentNotice, setAgentNotice] = useState<Notice & { panel: string }>()
  useLayoutEffect(() => {
    journal.onFailure((problem) => {
      if (problem === undefined) return setBackupError(undefined)
      setBackupError(
        history.add({
          source: 'Workspace',
          message: `Workspace backup failed. ${problem}`,
          level: 'edits',
          retry: () => void journal.flush(),
          dismiss: () => setBackupError(undefined),
        }),
      )
    })
  }, [journal, history])
  return {
    history,
    backupError,
    actionError,
    reportError,
    dropNotice,
    reportDrop,
    agentNotice,
    setAgentNotice,
  }
}
