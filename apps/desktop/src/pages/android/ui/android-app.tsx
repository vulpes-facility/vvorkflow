import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Folder,
  FolderGit2,
  PanelsTopLeft,
  RefreshCw,
  Unplug,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  legacyWorkspaceMessage,
  removalMessage,
  sameDefinition,
  workspaceFailure,
  hello,
  listProjects,
  listRecentWorkspaces,
} from '@/shared/api'
import { disconnect, resume, type Connection } from '../api/computers'
import { loadProjects, openProjects, type Opened } from '../api/workspace'
import { useSystemBack } from '../model/back'
import { Computers } from './computers'
import { Failure, IconAction, Note, Row, Section, TopBar } from './controls'
import { Workspace } from './workspace'

export function AndroidApp() {
  const [connection, setConnection] = useState<Connection>()
  const cache = useQueryClient()
  if (!connection) return <Computers opened={setConnection} />
  return (
    <Connected
      connection={connection}
      leave={() => {
        cache.removeQueries({ queryKey: ['pc'] })
        setConnection(undefined)
      }}
    />
  )
}

function Connected({
  connection,
  leave,
}: {
  connection: Connection
  leave: () => void
}) {
  const cache = useQueryClient()
  const [opened, setOpened] = useState<Opened>()
  const [access, setAccess] = useState(connection.welcome.permissions)
  const [lost, setLost] = useState<unknown>()
  const [recovering, setRecovering] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const [notice, setNotice] = useState<string>()
  const legacy =
    !!opened?.workspace.file && opened.workspace.version === undefined
  useEffect(() => {
    if (!opened || legacy || recovering || lost != null) return
    let revision = 0
    const stop = connection.workspaceWatch.subscribe({
      key: opened.workspace.key,
      update(next) {
        const request = ++revision
        setProblem(undefined)
        if (sameDefinition(opened.workspace, next)) return
        void loadProjects(next, opened.drafts).then((result) => {
          if (request !== revision) return
          const message = removalMessage(opened.workspace, next)
          if (message) setNotice(message)
          setOpened(result)
        })
      },
      failed(error) {
        ++revision
        setProblem(workspaceFailure(opened.workspace.key, error))
      },
    })
    return () => {
      ++revision
      stop()
    }
  }, [connection, opened, legacy, lost, recovering])

  const inFlight = useRef(false)
  useEffect(() => {
    let active = true
    async function refresh(reset: boolean) {
      if (!active || inFlight.current || document.hidden) return
      inFlight.current = true
      setRecovering(true)
      try {
        const welcome = reset ? await resume() : await hello()
        if (!active) return
        setAccess(welcome.permissions)
        setLost(undefined)
        await cache.invalidateQueries({ queryKey: ['pc'] })
      } catch (e) {
        if (active) setLost(e)
      } finally {
        inFlight.current = false
        if (active) setRecovering(false)
      }
    }
    const closed = () => void refresh(false)
    const show = () => void refresh(true)
    connection.events.addEventListener('closed', closed)
    connection.events.addEventListener('resume', show)
    window.addEventListener('online', show)
    document.addEventListener('visibilitychange', show)
    return () => {
      active = false
      connection.events.removeEventListener('closed', closed)
      connection.events.removeEventListener('resume', show)
      window.removeEventListener('online', show)
      document.removeEventListener('visibilitychange', show)
    }
  }, [cache, connection])
  return (
    <main className="flex h-full min-h-0 flex-col bg-background">
      {recovering ? (
        <Note>Reconnecting…</Note>
      ) : (
        lost != null && (
          <Failure
            error={lost}
            retry={() => connection.events.dispatchEvent(new Event('resume'))}
          />
        )
      )}
      {legacy && <Note>{legacyWorkspaceMessage}</Note>}
      {notice && <Note>{notice}</Note>}
      {problem != null && (
        <Failure error={problem} retry={connection.workspaceWatch.changed} />
      )}
      {opened ? (
        <Workspace
          opened={opened}
          canWrite={!!access?.includes('files.write')}
          canRun={!!access?.includes('terminal')}
          connection={connection}
          offline={lost != null || recovering}
          leave={() => {
            setOpened(undefined)
            setNotice(undefined)
            setProblem(undefined)
          }}
        />
      ) : (
        <Projects connection={connection} open={setOpened} leave={leave} />
      )}
    </main>
  )
}

function Projects({
  connection,
  open,
  leave,
}: {
  connection: Connection
  open: (data: Opened) => void
  leave: () => void
}) {
  const projects = useQuery({
    queryKey: ['pc', 'projects'],
    queryFn: listProjects,
  })
  const recent = useQuery({
    queryKey: ['pc', 'recent'],
    queryFn: listRecentWorkspaces,
  })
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
                detail={w.file ?? w.key}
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
                detail={p.path}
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
