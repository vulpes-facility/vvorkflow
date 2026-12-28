import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Folder,
  FolderGit2,
  PanelsTopLeft,
  RefreshCw,
  Unplug,
  X,
} from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  legacyWorkspaceMessage,
  removalMessage,
  sameDefinition,
  workspaceFailure,
} from '@/shared/api'
import {
  ActiveEngine,
  cn,
  displayPath,
  engineScope,
  useActiveEngine,
} from '@/shared/lib'
import { projectsQuery, recentQuery } from '../api/queries'
import { disconnect, resume, type Connection } from '../api/computers'
import { checkRelease, openReleasePage } from '../api/release'
import { loadProjects, openProjects, type Opened } from '../api/workspace'
import { useSystemBack } from '../model/back'
import { Computers } from './computers'
import { Failure, IconAction, Note, Row, Section, TopBar } from './controls'
import { Settings, SettingsButton, type OpenSettings } from './settings'
import { Workspace } from './workspace'

export function AndroidApp() {
  const [connection, setConnection] = useState<Connection>()
  // The refusal of the PC that the last connection ended with, which the
  // screen of the PCs shows with its update notice.
  const [refusal, setRefusal] = useState<unknown>()
  const [opener, setOpener] = useState<HTMLButtonElement>()
  const cache = useQueryClient()
  useEffect(() => {
    // Android Back can run outside a React event. Restore focus after React
    // removes hidden and inert from the screen that owns the button.
    if (opener) return () => opener.focus({ preventScroll: true })
  }, [opener])
  return (
    <>
      {/* Keep the connection, its watches and the current screen while Settings is open. */}
      <div className="h-full min-h-0" hidden={!!opener} inert={!!opener}>
        {connection ? (
          <ActiveEngine value={connection.computer.id}>
            <Connected
              connection={connection}
              openSettings={setOpener}
              leave={(refused) => {
                cache.removeQueries({
                  queryKey: engineScope(connection.computer.id),
                })
                setRefusal(refused)
                setConnection(undefined)
              }}
            />
          </ActiveEngine>
        ) : (
          <Computers
            opened={setConnection}
            openSettings={setOpener}
            refusal={refusal}
          />
        )}
      </div>
      {opener && (
        <Settings
          onClose={() => setOpener(undefined)}
          checkRelease={checkRelease}
          openReleasePage={openReleasePage}
        />
      )}
    </>
  )
}

function legacyWorkspace(opened: Opened) {
  return !!opened.workspace.file && opened.workspace.version === undefined
}

function Connected({
  connection,
  openSettings,
  leave,
}: {
  connection: Connection
  openSettings: OpenSettings
  /** Leaves the PC, with the refusal of its last probe, if any. */
  leave: (refused?: unknown) => void
}) {
  const cache = useQueryClient()
  const [opened, setOpened] = useState<Opened>()
  // The one recovery of the connection: while the PC cannot be reached, the
  // page waits for it; a probe that the PC refuses shows its failure.
  const reconnecting = useSyncExternalStore(
    connection.recovery.subscribe,
    connection.recovery.reconnecting,
  )
  const { welcome, refused } = useSyncExternalStore(
    connection.link.subscribe,
    connection.link.snapshot,
  )
  const offline = reconnecting || refused != null
  const access = welcome.permissions
  const [problem, setProblem] = useState<unknown>()
  const [notice, setNotice] = useState<string>()
  useEffect(() => {
    if (!opened || legacyWorkspace(opened) || offline) return
    // Only the answer to the last read counts.
    const latest = { read: 0 }
    const stop = connection.workspaceWatch.subscribe({
      key: opened.workspace.key,
      update(next) {
        const request = (latest.read += 1)
        setProblem(undefined)
        if (sameDefinition(opened.workspace, next)) return
        void loadProjects(next, opened.drafts).then((result) => {
          if (request !== latest.read) return
          const message = removalMessage(opened.workspace, next)
          if (message) setNotice(message)
          setOpened(result)
        })
      },
      failed(error) {
        latest.read += 1
        setProblem(workspaceFailure(opened.workspace.key, error))
      },
    })
    return () => {
      latest.read += 1
      stop()
    }
  }, [connection, opened, offline])

  // Each probe that reaches the PC reads the lists and the files again.
  useEffect(
    () =>
      connection.link.onRestored(
        () =>
          void cache.invalidateQueries({
            queryKey: engineScope(connection.computer.id),
          }),
      ),
    [cache, connection],
  )
  // When the app comes back to the front or the network comes back, the app
  // core opens the connection again, and the recovery probes the PC.
  useEffect(() => {
    const reopen = () => {
      if (!document.hidden) resume()
    }
    window.addEventListener('online', reopen)
    document.addEventListener('visibilitychange', reopen)
    return () => {
      window.removeEventListener('online', reopen)
      document.removeEventListener('visibilitychange', reopen)
    }
  }, [])
  return (
    <main className="relative flex h-full min-h-0 flex-col bg-background">
      {opened ? (
        <Workspace
          opened={opened}
          canWrite={!!access?.includes('files.write')}
          canRun={!!access?.includes('terminal')}
          connection={connection}
          offline={offline}
          leave={() => {
            setOpened(undefined)
            setNotice(undefined)
            setProblem(undefined)
          }}
        />
      ) : (
        <Projects
          connection={connection}
          openSettings={openSettings}
          open={(next) => {
            setNotice(
              legacyWorkspace(next) ? legacyWorkspaceMessage : undefined,
            )
            setOpened(next)
          }}
          leave={() => leave(refused)}
        />
      )}
      <ConnectionState
        reconnecting={reconnecting}
        error={refused ?? problem}
        retry={refused != null ? resume : connection.workspaceWatch.changed}
        notice={notice}
        dismiss={() => setNotice(undefined)}
      />
    </main>
  )
}

/**
 * The state of the connection to the PC, over the page, above the bar of
 * the workspace and the soft keyboard: it never moves the page or resizes a
 * terminal (docs/architecture/android.md, "Terminals and recovery").
 */
function ConnectionState({
  reconnecting,
  error,
  retry,
  notice,
  dismiss,
}: {
  reconnecting: boolean
  error: unknown
  retry: () => void
  notice?: string
  dismiss: () => void
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-20 z-20 flex flex-col items-center px-3">
      {/* The live region stays, so that each new state is heard. */}
      <p
        role="status"
        aria-live="polite"
        className={cn(
          'pointer-events-auto text-sm',
          reconnecting &&
            'rounded-full border border-hairline bg-popover px-4 py-2 text-popover-foreground shadow-overlay',
        )}
      >
        {reconnecting && 'Reconnecting…'}
      </p>
      {!reconnecting && (error != null || notice) && (
        <div className="pointer-events-auto max-h-[50dvh] w-full max-w-md overflow-y-auto rounded-lg border border-hairline bg-popover shadow-overlay">
          {error != null ? (
            <Failure error={error} retry={retry} />
          ) : (
            <div className="flex items-start">
              <div className="min-w-0 flex-1 wrap-anywhere">
                <Note>{notice}</Note>
              </div>
              <IconAction label="Dismiss notice" icon={X} action={dismiss} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Projects({
  connection,
  openSettings,
  open,
  leave,
}: {
  connection: Connection
  openSettings: OpenSettings
  open: (data: Opened) => void
  leave: () => void
}) {
  const engine = useActiveEngine()
  const projects = useQuery(projectsQuery(engine))
  const recent = useQuery(recentQuery(engine))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pc = connection.computer
  async function close() {
    if (busy) return
    setBusy(true)
    try {
      await disconnect()
      leave()
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  useSystemBack(() => void close())
  async function select(path: string) {
    if (busy) return
    setError(undefined)
    setBusy(true)
    try {
      open(await openProjects(path))
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  const known = new Set(recent.data?.map((w) => w.key))
  const folders = projects.data?.filter((p) => !known.has(p.path))
  return (
    <>
      <TopBar title="Workspaces" detail={pc.name}>
        <IconAction
          label="Refresh workspaces"
          icon={RefreshCw}
          disabled={busy}
          action={() => {
            void recent.refetch()
            void projects.refetch()
          }}
        />
        <SettingsButton open={openSettings} disabled={busy} />
        <IconAction
          label="Disconnect"
          icon={Unplug}
          disabled={busy}
          action={() => void close()}
        />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {busy && <Note>Opening…</Note>}
        {error != null && <Failure error={error} />}
        {recent.error && (
          <Failure error={recent.error} retry={() => void recent.refetch()} />
        )}
        {projects.error && (
          <Failure
            error={projects.error}
            retry={() => void projects.refetch()}
          />
        )}
        {!!recent.data?.length && (
          <Section title="Recent">
            {recent.data.map((w) => (
              <Row
                key={w.key}
                title={w.name}
                detail={displayPath(w.file ?? w.key)}
                icon={w.file ? PanelsTopLeft : Folder}
                action={() => void select(w.file ?? w.key)}
                disabled={busy}
              />
            ))}
          </Section>
        )}
        {!!folders?.length && (
          <Section title="Projects">
            {folders.map((p) => (
              <Row
                key={p.path}
                title={p.name}
                detail={displayPath(p.path)}
                icon={p.git ? FolderGit2 : Folder}
                action={() => void select(p.path)}
                disabled={busy}
              />
            ))}
          </Section>
        )}
        {(projects.isPending || recent.isPending) && (
          <Note>Loading workspaces…</Note>
        )}
        {!recent.data?.length &&
          !projects.data?.length &&
          recent.isSuccess &&
          projects.isSuccess && (
            <Note>
              Open a project under the projects root on {pc.name}, then refresh
              this list.
            </Note>
          )}
      </div>
    </>
  )
}
