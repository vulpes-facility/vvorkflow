import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ExternalLink,
  Files,
  Folder,
  FolderTree,
  GitCompareArrows,
  RefreshCw,
  Search,
  SquareTerminal,
  TextSearch as SearchText,
} from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DirectoryEntry, SessionInfo } from '@/shared/api'
import { pathStatus } from '@/shared/git'
import { cn, displayPath, relativeName, useActiveEngine } from '@/shared/lib'
import { Button } from '@/shared/ui'
import { FileCopySheet } from './file-copy-sheet'
import { useWideWorkspace } from '../model/narrow'
import { moveEntry, workspaceKey } from '../model/keyboard'
import { useSystemBack } from '../model/back'
import { sameFile, type FileRef } from '../model/drafts'
import {
  usePorts,
  type Checkout,
  type Connection,
  type CopyTarget,
  type Opened,
} from '../model/ports'
import { folderQuery, pcKeys, statusQuery } from '../model/queries'
import { Failure, IconAction, Note, Row, Section, TopBar } from './controls'
import { Changes } from './changes'
import { DiffView } from './diff-view'
import { ExternalLinkSheet } from './external-link-sheet'
import { FileEditor, type Place } from './file-editor'
import { QuickOpen } from './quick-open'
import { Shell, Terminals } from './terminals'
import { TextSearch } from './text-search'

type View = 'files' | 'quick' | 'search' | 'changes' | 'terminal'

function parent(path: string) {
  return path.split('/').slice(0, -1).join('/')
}
function byName(a: DirectoryEntry, b: DirectoryEntry) {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  return a.name.localeCompare(b.name, undefined, { numeric: true })
}

export function Workspace({
  opened,
  connection,
  canWrite,
  canRun,
  offline,
  leave,
}: {
  opened: Opened
  connection: Connection
  canWrite: boolean
  canRun: boolean
  offline: boolean
  leave: () => void
}) {
  const { workspace, trees, drafts, unavailable } = opened
  const { watch, hub } = connection
  const cache = useQueryClient()
  const [folder, setFolder] = useState<
    { tree: Checkout; path: string } | undefined
  >(() => (trees.length === 1 ? { tree: trees[0], path: '' } : undefined))
  const [copy, setCopy] = useState<CopyTarget>()
  const [link, setLink] = useState<string>()
  // A file of a search opens at its match.
  const [file, setFile] = useState<FileRef & { at?: Place }>()
  const wide = useWideWorkspace()
  const [view, setView] = useState<View>('files')
  const terminal = view === 'terminal'
  const reviewing = view === 'changes'
  const [diff, setDiff] = useState<FileRef>()
  const [session, setSession] = useState<SessionInfo>()
  const [busy, lock] = useState(false)
  const detail = !!file || !!session || !!diff
  const showList = wide || !detail
  const readingFolder = showList && view === 'files' && !offline
  const edits = useSyncExternalStore(drafts.subscribe, drafts.snapshot)
  const failure = useSyncExternalStore(drafts.subscribe, drafts.failure)
  if (folder && !trees.some((tree) => tree.worktree === folder.tree.worktree)) {
    setFolder(undefined)
  }
  const root = folder?.tree.worktree
  const ports = usePorts()
  const pc = useActiveEngine()
  const path = folder?.path ?? ''
  const directory = useQuery({
    ...folderQuery(ports, pc, watch, root, path, byName),
    enabled: !!root && readingFolder,
  })
  // The status of the folder gives the files the marks of the Explorer.
  const status = useQuery({
    ...statusQuery(ports, pc, watch, root ?? ''),
    enabled: !!root && readingFolder,
  })
  useEffect(
    () =>
      watch.subscribe((change) => {
        void cache.invalidateQueries({
          queryKey: pcKeys.files(pc, change.worktree),
        })
      }),
    [watch, cache, pc],
  )
  // The changes watch each worktree; a diff watches the worktree of its file,
  // and the files watch the one of the folder. A new set keeps the watches
  // that it shares with the old one. Paths have no NUL.
  const watching =
    reviewing && showList
      ? trees.map((tree) => tree.worktree).join('\0')
      : (diff?.worktree ?? [file?.worktree, root].filter(Boolean).join('\0'))
  useEffect(() => {
    watch.sync(new Set(watching ? watching.split('\0') : []))
  }, [watch, watching])
  useEffect(() => () => watch.sync(new Set()), [watch])
  useEffect(() => {
    const save = () => {
      void drafts.flush().catch(() => {})
    }
    const pause = () => {
      if (document.hidden) save()
    }
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', pause)
    return () => {
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', pause)
    }
  }, [drafts])
  useEffect(
    () =>
      hub.onEnd((id) => {
        setSession((current) => (current?.id === id ? undefined : current))
        void cache.invalidateQueries({
          queryKey: pcKeys.sessions(pc, workspace.key),
        })
      }),
    [hub, cache, pc, workspace.key],
  )
  function navigate(next: View) {
    if (busy || next === view || (next === 'terminal' && !canRun)) return
    if (file) void drafts.flush().catch(() => {})
    setSession(undefined)
    setDiff(undefined)
    setFile(undefined)
    setView(next)
  }
  async function back(list = false) {
    if (copy) {
      setCopy(undefined)
      return
    }
    if (link) {
      setLink(undefined)
      return
    }
    if (busy) return
    if (!list && detail) {
      if (file) void drafts.flush().catch(() => {})
      setDiff(undefined)
      setSession(undefined)
      setFile(undefined)
      return
    }
    if (view !== 'files') {
      navigate('files')
      return
    }
    if (folder && path) {
      setFolder({ ...folder, path: parent(path) })
      return
    }
    if (folder && trees.length > 1) {
      setFolder(undefined)
      return
    }
    lock(true)
    try {
      await drafts.flush()
      leave()
    } catch {
      lock(false)
    }
  }
  useSystemBack(() => void back())
  function enter(entry: DirectoryEntry) {
    if (busy || !folder) return
    if (file) void drafts.flush().catch(() => {})
    const child = path ? path + '/' + entry.name : entry.name
    if (entry.kind === 'folder') setFolder({ ...folder, path: child })
    else setFile({ worktree: folder.tree.worktree, path: child })
  }
  // Permission changes close the old transport. Keep unsaved text but do
  // not leave a terminal attached once the PC withdraws access.
  if (!canRun && terminal) {
    setSession(undefined)
    setView('files')
  }
  const atTop = !folder || (trees.length === 1 && !path)
  return (
    <>
      {copy && (
        <FileCopySheet
          target={copy}
          offline={offline}
          onClose={() => setCopy(undefined)}
        />
      )}
      {link && (
        <ExternalLinkSheet
          url={link}
          onOpen={ports.system.openLink}
          onClose={() => setLink(undefined)}
        />
      )}
      {failure && (
        <Failure
          error={failure}
          retry={() => void drafts.flush().catch(() => {})}
        />
      )}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The controls of the workspace pass their unused shortcuts here. */}
      <div
        className="flex min-h-0 flex-1"
        onKeyDown={(event) => {
          if (
            busy ||
            copy ||
            link ||
            event.defaultPrevented ||
            (event.target as Element).closest(
              '[data-terminal], [role="dialog"], [role="menu"]',
            )
          )
            return
          const command = workspaceKey(event.nativeEvent)
          if (!command || command === 'preview' || command === 'save') return
          if (command === 'back') void back()
          else if (!offline && trees.length) {
            if (view === command && detail) void back()
            else navigate(command)
          } else return
          event.preventDefault()
        }}
      >
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Rows use arrow keys inside the list. */}
        <div
          role="region"
          aria-label="Workspace list"
          onKeyDown={(event) =>
            moveEntry(event.nativeEvent, event.currentTarget)
          }
          inert={busy && detail}
          className={cn(
            'flex min-w-0 flex-1 flex-col',
            wide && 'w-(--vv-phone-min-w) flex-none border-r border-hairline',
            !showList && 'hidden',
          )}
        >
          {view === 'search' ? (
            <TextSearch
              title={workspace.name}
              trees={trees}
              offline={offline}
              hidden={!showList}
              back={() => navigate('files')}
              open={(worktree, path, at) => {
                const tree = trees.find((t) => t.worktree === worktree)
                if (tree) setFolder({ tree, path: parent(path) })
                setFile({ worktree, path, at })
              }}
            />
          ) : !showList ? null : terminal ? (
            <Terminals
              list={connection.sessions}
              workspace={workspace}
              trees={trees}
              selected={folder?.tree}
              open={setSession}
              current={session?.id}
              back={() => navigate('files')}
              disabled={offline || busy}
              lock={lock}
            />
          ) : view === 'quick' ? (
            <QuickOpen
              source={connection.computer.id}
              title={workspace.name}
              trees={trees}
              offline={offline}
              back={() => navigate('files')}
              open={(worktree, path) => {
                const tree = trees.find((t) => t.worktree === worktree)
                if (tree) setFolder({ tree, path: parent(path) })
                setFile({ worktree, path })
                setView('files')
              }}
            />
          ) : reviewing ? (
            <Changes
              title={workspace.name}
              trees={trees}
              watch={watch}
              offline={offline}
              back={() => navigate('files')}
              open={setDiff}
              current={diff}
              openFolder={(tree, path) => {
                setFolder({ tree, path })
                navigate('files')
              }}
            />
          ) : (
            <>
              <TopBar
                title={
                  relativeName(path) || folder?.tree.name || workspace.name
                }
                detail={path || folder?.tree.branch || connection.computer.name}
                back={() => void back(true)}
              >
                {trees.length > 0 && (
                  <IconAction
                    label="Changes"
                    icon={GitCompareArrows}
                    action={() => navigate('changes')}
                    disabled={offline}
                  />
                )}
                {trees.length > 0 && (
                  <IconAction
                    label="Quick Open"
                    icon={Search}
                    action={() => navigate('quick')}
                    disabled={offline}
                  />
                )}
                {trees.length > 0 && (
                  <IconAction
                    label="Search"
                    icon={SearchText}
                    action={() => navigate('search')}
                    disabled={offline}
                  />
                )}
                {root && (
                  <IconAction
                    label="Refresh files"
                    icon={RefreshCw}
                    action={() => void directory.refetch()}
                    disabled={offline || directory.isFetching}
                  />
                )}
              </TopBar>
              <div
                key={JSON.stringify(folder)}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                {atTop && !canRun && (
                  <Note>
                    To use a terminal, allow Run terminals in Settings → Engine
                    on the PC.
                  </Note>
                )}
                {atTop &&
                  unavailable.map((project) => (
                    <Failure
                      key={project}
                      error={
                        'Cannot open ' +
                        project +
                        '. Check the projects root on the PC.'
                      }
                    />
                  ))}
                {atTop && drafts.unreadable && (
                  <Note>
                    {drafts.unreadable === 'drafts'
                      ? 'Some unsaved drafts on this device cannot be read. They stay in the backup.'
                      : 'The backup of this workspace comes from another version of the app. It stays unchanged, and new edits are not backed up.'}
                  </Note>
                )}
                {atTop && edits.length > 0 && (
                  <Section title="Unsaved changes">
                    {edits.map((draft) => (
                      <Row
                        key={JSON.stringify([draft.worktree, draft.path])}
                        icon={{ file: relativeName(draft.path) }}
                        title={draft.path}
                        detail={displayPath(draft.worktree)}
                        action={() => {
                          const tree = trees.find(
                            (t) => t.worktree === draft.worktree,
                          )
                          if (tree)
                            setFolder({ tree, path: parent(draft.path) })
                          setFile({
                            worktree: draft.worktree,
                            path: draft.path,
                          })
                        }}
                      />
                    ))}
                  </Section>
                )}
                {!folder ? (
                  <Section title="Projects and worktrees">
                    {trees.map((tree) => (
                      <Row
                        key={tree.worktree}
                        title={tree.name}
                        detail={
                          tree.branch
                            ? tree.branch + '  ' + displayPath(tree.worktree)
                            : displayPath(tree.worktree)
                        }
                        icon={FolderTree}
                        action={() => setFolder({ tree, path: '' })}
                      />
                    ))}
                  </Section>
                ) : (
                  <>
                    {directory.isPending && <Note>Reading folder…</Note>}
                    {directory.error && (
                      <Failure
                        error={directory.error}
                        retry={() => void directory.refetch()}
                      />
                    )}
                    {directory.data?.length === 0 && (
                      <Note>This folder is empty.</Note>
                    )}
                    {directory.data?.map((entry) => {
                      const child = path ? path + '/' + entry.name : entry.name
                      const inFolder = entry.kind === 'folder'
                      return (
                        <div className="flex items-center" key={entry.name}>
                          <Row
                            icon={inFolder ? Folder : { file: entry.name }}
                            title={entry.name}
                            current={
                              !!file &&
                              sameFile(file, {
                                worktree: folder.tree.worktree,
                                path: child,
                              })
                            }
                            status={pathStatus(status.data, child, inFolder)}
                            folder={inFolder}
                            changed={edits.some((d) =>
                              sameFile(d, {
                                worktree: folder.tree.worktree,
                                path: child,
                              }),
                            )}
                            action={() => enter(entry)}
                          />
                          {!inFolder && (
                            <IconAction
                              icon={ExternalLink}
                              label={'Open a copy of ' + entry.name}
                              disabled={offline}
                              action={() =>
                                setCopy({
                                  id: connection.computer.id,
                                  workspace: workspace.key,
                                  worktree: folder.tree.worktree,
                                  path: child,
                                })
                              }
                            />
                          )}
                        </div>
                      )
                    })}
                  </>
                )}
              </div>
            </>
          )}
          {showList && (view === 'files' || terminal) && (
            <nav
              aria-label="Workspace"
              className="flex shrink-0 gap-2 border-t border-hairline bg-chrome px-3 py-2"
            >
              <Button
                variant={!terminal ? 'secondary' : 'ghost'}
                aria-pressed={!terminal}
                className="h-12 flex-1 gap-2 text-lg"
                onClick={() => navigate('files')}
                disabled={busy}
              >
                <Files className="size-5" />
                Files
              </Button>
              <Button
                variant={terminal ? 'secondary' : 'ghost'}
                aria-pressed={terminal}
                className="h-12 flex-1 gap-2 text-lg"
                onClick={() => navigate('terminal')}
                disabled={busy || !canRun}
              >
                <SquareTerminal className="size-5" />
                Terminal
              </Button>
            </nav>
          )}
        </div>
        {(wide || detail) && (
          <div
            className="flex min-w-0 flex-1 flex-col"
            role="region"
            aria-label="Workspace detail"
          >
            {session && canRun ? (
              <Shell
                key={session.id}
                lock={lock}
                session={hub.session(session)}
                kill={() => hub.kill(session.id)}
                info={session}
                back={() => void back()}
                offline={offline}
                confirmLink={setLink}
              />
            ) : diff ? (
              <DiffView
                key={JSON.stringify(diff)}
                file={diff}
                watch={watch}
                offline={offline}
                back={() => void back()}
              />
            ) : file ? (
              <FileEditor
                key={JSON.stringify(file)}
                file={file}
                reveal={file.at}
                confirmLink={setLink}
                worktrees={trees.map(({ worktree }) => worktree)}
                openEntry={({ worktree, path, entry }) => {
                  if (busy) return
                  void drafts.flush().catch(() => {})
                  const tree = trees.find(
                    (other) => other.worktree === worktree,
                  )
                  const isFolder = entry === 'folder'
                  if (tree)
                    setFolder({ tree, path: isFolder ? path : parent(path) })
                  setFile(isFolder ? undefined : { worktree, path })
                }}
                book={drafts}
                readOnly={!canWrite}
                watch={watch}
                busy={busy}
                lock={lock}
                offline={offline}
                back={() => void back()}
              />
            ) : (
              <div className="grid flex-1 place-content-center">
                <Note>
                  {terminal
                    ? 'Select a terminal or start a new one.'
                    : reviewing
                      ? 'Select a change to see its diff.'
                      : 'Select a file to open it.'}
                </Note>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
