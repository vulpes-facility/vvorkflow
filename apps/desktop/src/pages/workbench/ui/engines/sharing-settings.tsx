import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder, Layers } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type {
  LocalSharing,
  ShareStatus,
  SharingAction,
  SharingState,
} from '@/shared/api'
import { errorText } from '@/shared/lib'
import { Button, DialogDescription } from '@/shared/ui'
import { displayPath } from '../../model/display-path'
import { EngineDialog } from './engine-dialog'

const key = ['local-sharing']

/** The words of each status, and the action that changes it. */
const statuses: Record<
  ShareStatus,
  { label: string; action: string; change: SharingAction['action'] }
> = {
  shared: { label: 'Shared', action: 'Hide', change: 'hideWorkspace' },
  hidden: { label: 'Hidden', action: 'Show', change: 'showWorkspace' },
  notShared: { label: 'Not shared', action: 'Share', change: 'shareWorkspace' },
}

/**
 * The recent workspaces of the local engine with what the other devices see
 * of each one (docs/architecture/peers.md, "Shared workspaces"): Shared,
 * Hidden or Not shared, with the action that changes it. A list of hidden
 * workspaces that cannot be read hides each one, until the owner resets it.
 */
export function SharingSettings({
  sharing,
  disabled,
}: {
  sharing: LocalSharing
  disabled: boolean
}) {
  const cache = useQueryClient()
  const state = useQuery({
    queryKey: key,
    queryFn: () => sharing.change({ action: 'readSharing' }),
    retry: false,
    refetchOnWindowFocus: false,
  })
  useEffect(
    () =>
      sharing.subscribe?.(
        () => void cache.invalidateQueries({ queryKey: key }),
      ),
    [sharing, cache],
  )
  const [busy, setBusy] = useState<string>()
  const [problem, setProblem] = useState<string>()
  const [resetting, setResetting] = useState(false)
  const resetButton = useRef<HTMLButtonElement>(null)
  async function change(action: SharingAction, id: string) {
    setBusy(id)
    setProblem(undefined)
    await sharing
      .change(action)
      .then((next) => cache.setQueryData<SharingState>(key, next))
      .catch((error: unknown) => setProblem(errorText(error)))
      .finally(() => setBusy(undefined))
  }
  const data = state.data
  const blocked = disabled || busy !== undefined
  return (
    <section className="grid min-w-0 gap-2" aria-label="Shared workspaces">
      <h3 className="text-xs font-medium text-muted-foreground">
        Shared workspaces
      </h3>
      <p className="text-xs text-muted-foreground">
        Other devices see the projects root and the workspaces that you share,
        except the ones that you hide.
      </p>
      {state.isLoading && <p role="status">Reading shared workspaces…</p>}
      {state.error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {errorText(state.error)}
        </p>
      )}
      {data?.problem && (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="text-xs wrap-anywhere text-destructive">
            {data.problem}
          </p>
          <Button
            ref={resetButton}
            size="sm"
            variant="outline"
            disabled={blocked}
            onClick={() => setResetting(true)}
          >
            Reset list
          </Button>
        </div>
      )}
      {problem && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
      {data &&
        (data.workspaces.length ? (
          <ul
            aria-label="Recent workspaces of this computer"
            className="grid min-w-0 divide-y divide-hairline"
          >
            {data.workspaces.map((workspace) => {
              const status = statuses[workspace.status]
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
                    <span className="truncate text-foreground">
                      {workspace.name}
                    </span>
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
                      disabled={blocked || !!data.problem}
                      aria-label={`${status.action} ${workspace.name}`}
                      onClick={() =>
                        void change(
                          {
                            action: status.change,
                            key: workspace.key,
                          } as SharingAction,
                          workspace.key,
                        )
                      }
                    >
                      {status.action}
                    </Button>
                  </span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            No recent workspaces on this computer.
          </p>
        ))}
      <EngineDialog
        open={resetting}
        title="Reset the list of hidden workspaces"
        action="Reset list"
        destructive
        disabled={blocked}
        onSubmit={async () => {
          const next = await sharing.change({ action: 'resetHidden' })
          cache.setQueryData<SharingState>(key, next)
        }}
        onClose={() => setResetting(false)}
        finalFocus={() => resetButton.current}
      >
        <DialogDescription>
          The new list is empty, so each workspace that you hid before is
          visible to the other devices again.
        </DialogDescription>
      </EngineDialog>
    </section>
  )
}
