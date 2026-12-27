import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder, Layers } from 'lucide-react'
import { useState } from 'react'
import type { LocalSharing, SharingAction, SharingState } from '@/shared/api'
import { errorText } from '@/shared/lib'
import { Button, DialogDescription } from '@/shared/ui'
import { displayPath } from '../../model/display-path'
import { shareStatuses, sharingKey, sharingQuery } from '../../model/sharing'
import { EngineDialog } from './engine-dialog'

/**
 * The recent workspaces of the local engine in a modal dialog, each with
 * what the other devices see of it, **Shared**, **Hidden** or **Not
 * shared**, and the action that changes it (`docs/architecture/peers.md`,
 * "Shared workspaces", rule 13). It acts only through the sharing port.
 * While an action runs, the dialog shows progress and stays open, and the
 * action keeps the focus on its button; a problem shows in the footer, so
 * the rows never move.
 */
export function SharingDialog({
  sharing,
  open,
  onClose,
  finalFocus,
}: {
  sharing: LocalSharing
  open: boolean
  onClose: () => void
  finalFocus: () => HTMLElement | null
}) {
  const cache = useQueryClient()
  const state = useQuery(sharingQuery(sharing))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  if (!open && problem !== undefined) setProblem(undefined)
  async function change(action: SharingAction) {
    setBusy(true)
    setProblem(undefined)
    await sharing
      .change(action)
      .then((next) => cache.setQueryData<SharingState>(sharingKey, next))
      .catch((error: unknown) => setProblem(errorText(error)))
      .finally(() => setBusy(false))
  }
  return (
    <EngineDialog
      open={open}
      title="Shared workspaces"
      busy={busy}
      problem={
        problem ??
        (state.error ? errorText(state.error) : undefined) ??
        state.data?.problem ??
        undefined
      }
      onClose={onClose}
      finalFocus={finalFocus}
    >
      <DialogDescription>
        Other devices see the projects root and the workspaces that you share,
        except the ones that you hide.
      </DialogDescription>
      <SharingList sharing={sharing} busy={busy} onChange={change} />
    </EngineDialog>
  )
}

/**
 * The rows of the dialog. The dialog mounts them each time it opens, so each
 * opening reads the list again.
 */
function SharingList({
  sharing,
  busy,
  onChange,
}: {
  sharing: LocalSharing
  busy: boolean
  onChange: (action: SharingAction) => void
}) {
  const state = useQuery({ ...sharingQuery(sharing), refetchOnMount: 'always' })
  const data = state.data
  if (state.isLoading) return <p role="status">Reading shared workspaces…</p>
  if (!data) return null
  if (!data.workspaces.length)
    return (
      <p className="text-xs text-muted-foreground">
        No recent workspaces on this computer.
      </p>
    )
  return (
    <ul
      aria-label="Recent workspaces of this computer"
      className="grid min-w-0 divide-y divide-hairline"
    >
      {data.workspaces.map((workspace) => {
        const status = shareStatuses[workspace.status]
        const Icon = workspace.file ? Layers : Folder
        return (
          <li
            key={workspace.key}
            className="grid min-h-row grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-1"
          >
            <Icon
              aria-hidden
              strokeWidth={1.75}
              className="size-icon text-subtle-foreground"
            />
            <span className="grid min-w-0">
              <span className="truncate text-foreground">{workspace.name}</span>
              <span
                dir="rtl"
                className="truncate text-xs text-muted-foreground"
              >
                <bdi>{displayPath(workspace.file ?? workspace.key)}</bdi>
              </span>
            </span>
            <span className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {status.label}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busy || state.isFetching || !!state.error || !!data.problem
                }
                // The button of the action keeps the focus while it runs.
                focusableWhenDisabled={busy}
                aria-label={`${status.action} ${workspace.name}`}
                onClick={() =>
                  onChange({
                    action: status.change,
                    key: workspace.key,
                  } as SharingAction)
                }
              >
                {status.action}
              </Button>
            </span>
          </li>
        )
      })}
    </ul>
  )
}
