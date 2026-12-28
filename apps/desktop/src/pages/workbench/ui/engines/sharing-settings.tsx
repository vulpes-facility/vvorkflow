import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { workspacesDisplay, type LocalSharing } from '@/shared/api'
import { errorText } from '@/shared/lib'
import { Button, DialogDescription, LastFocus } from '@/shared/ui'
import { PanelNoticesContext, type Notice } from '../../model/notices'
import { sharingQuery, sharingSummary } from '../../model/sharing'
import { baseKeys } from '../../model/query-keys'
import { sharingDisplay } from '../../model/workspace-display'
import { EngineDialog } from './engine-dialog'
import { SharingDialog } from './sharing-dialog'

/**
 * The row of the shared workspaces of the local engine in Settings > Engine
 * (`docs/architecture/peers.md`, "Shared workspaces", rule 13): the number
 * of the workspaces in each status, and **Manage…**, which opens them in a
 * modal dialog. The row keeps one height while it reads and after an error;
 * a transient failure keeps the last summary.
 * A list of hidden workspaces that cannot be read hides each one, until the
 * owner resets it. The problems go to the status bar while the Settings tab
 * `panel` is the active one (`docs/conventions/design.md`, "Shell", item 8).
 */
export function SharingSettings({
  sharing,
  panel,
}: {
  sharing: LocalSharing
  panel: string
}) {
  const cache = useQueryClient()
  const state = useQuery(sharingQuery(sharing))
  const last = state.data?.workspaces ?? sharingDisplay(workspacesDisplay())
  useEffect(
    () =>
      sharing.subscribe?.(
        () => void cache.invalidateQueries({ queryKey: baseKeys.sharing }),
      ),
    [sharing, cache],
  )
  const [managing, setManaging] = useState(false)
  const [resetting, setResetting] = useState(false)
  const manage = useRef<HTMLButtonElement>(null)
  // The Reset list action of the status bar, which has the focus again when
  // the owner keeps the list.
  // The action of the status bar that opened the reset, which can go
  // before this view does: only weakly.
  const opener = useRef(new LastFocus<HTMLElement>())
  const summary = useId()
  const notices = useContext(PanelNoticesContext)
  const readProblem = state.error ? errorText(state.error) : undefined
  const listProblem = state.data?.problem ?? undefined
  const { refetch } = state
  useEffect(() => {
    const found: Notice[] = []
    if (listProblem)
      found.push({
        source: 'Workspace',
        message: listProblem,
        level: 'state',
        action: {
          label: 'Reset list',
          run: (trigger) => {
            // A pointer click in WebKit leaves focus outside the button.
            opener.current.remember(trigger)
            setResetting(true)
          },
        },
      })
    if (readProblem)
      found.push({
        source: 'Workspace',
        message: readProblem,
        level: 'state',
        retry: () => void refetch(),
      })
    notices.set(panel, found)
  }, [notices, panel, listProblem, readProblem, refetch])
  useEffect(() => () => notices.set(panel, []), [notices, panel])
  return (
    // A narrow tab gives the summary a line of its own, under the label and
    // Manage…; a wide one puts Manage… beside both lines.
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
      <span className="col-start-1 row-start-1 font-medium">
        Shared workspaces
      </span>
      <span
        id={summary}
        className="col-span-2 col-start-1 row-start-2 truncate text-xs text-muted-foreground @lg/content:col-span-1"
      >
        {last ? sharingSummary(last) : state.error ? 'Unavailable' : 'Reading…'}
      </span>
      <Button
        ref={manage}
        size="sm"
        variant="outline"
        className="col-start-2 row-start-1 @lg/content:row-span-2"
        aria-haspopup="dialog"
        aria-describedby={summary}
        onClick={() => setManaging(true)}
      >
        Manage…
      </Button>
      <SharingDialog
        sharing={sharing}
        open={managing}
        onClose={() => setManaging(false)}
        finalFocus={() => manage.current}
      />
      <EngineDialog
        open={resetting}
        title="Reset the list of hidden workspaces"
        action="Reset list"
        destructive
        onSubmit={async () => {
          const next = await sharing.change({ action: 'resetHidden' })
          cache.setQueryData(baseKeys.sharing, next)
        }}
        onClose={() => setResetting(false)}
        // After a reset, the action of the status bar goes with the problem:
        // Manage… has the focus.
        finalFocus={() => {
          const element = opener.current.recall()
          return element?.isConnected ? element : manage.current
        }}
      >
        <DialogDescription>
          The new list is empty, so each workspace that you hid before is
          visible to the other devices again.
        </DialogDescription>
      </EngineDialog>
    </div>
  )
}
