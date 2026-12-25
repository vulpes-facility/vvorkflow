import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder, Layers } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import type {
  LocalSharing,
  ShareStatus,
  SharingAction,
  SharingState,
} from '@/shared/api'
import { errorText } from '@/shared/lib'
import { Button, DialogDescription } from '@/shared/ui'
import { displayPath } from '../../model/display-path'
import { PanelNoticesContext, type Notice } from '../../model/notices'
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
 * The problems go to the status bar while the Settings tab `panel` is the
 * active one, so the rows never move (`docs/conventions/design.md`,
 * "Shell", item 8).
 */
export function SharingSettings({
  sharing,
  disabled,
  panel,
}: {
  sharing: LocalSharing
  disabled: boolean
  panel: string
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
  const list = useRef<HTMLUListElement>(null)
  // The Reset list action of the status bar, which has the focus again when
  // the owner keeps the list.
  const opener = useRef<HTMLElement | null>(null)
  const notices = useContext(PanelNoticesContext)
  const readProblem = state.error ? errorText(state.error) : undefined
  const listProblem = state.data?.problem ?? undefined
  const { refetch } = state
  useEffect(() => {
    const found: Notice[] = []
    if (problem)
      found.push({
        source: 'Workspace',
        message: problem,
        level: 'action',
        dismiss: () => setProblem(undefined),
      })
    if (listProblem)
      found.push({
        source: 'Workspace',
        message: listProblem,
        level: 'state',
        action: {
          label: 'Reset list',
          run: (trigger) => {
            // A pointer click in WebKit leaves focus outside the button.
            opener.current = trigger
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
  }, [notices, panel, problem, listProblem, readProblem, refetch])
  useEffect(() => () => notices.set(panel, []), [notices, panel])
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
      {data &&
        (data.workspaces.length ? (
          <ul
            ref={list}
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
        // After a reset, the action of the status bar goes with the problem:
        // the first action of the list has the focus.
        finalFocus={() =>
          opener.current?.isConnected
            ? opener.current
            : (list.current?.querySelector<HTMLElement>(
                'button:not(:disabled)',
              ) ?? null)
        }
      >
        <DialogDescription>
          The new list is empty, so each workspace that you hid before is
          visible to the other devices again.
        </DialogDescription>
      </EngineDialog>
    </section>
  )
}
