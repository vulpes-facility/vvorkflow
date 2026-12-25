import { displayPath, childPath } from '../../model/display-path'
import { ChoiceButton } from '../command-palette/command-palette'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { JournalContext } from '../../model/workspace-journal'
import { useContext, useRef, useState, useEffect } from 'react'
import type { Platform } from '@/shared/lib'
import type { ExternalAction, ExternalEntryApps } from '@/shared/api'
import {
  Button,
  DialogFooter,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import {
  canTransfer,
  buildTree,
  directoryQuery,
  entryNodeId,
  folderOf,
  openWithItem,
  joinPath,
  repositoryNodeId,
  worktreeNodeId,
  type DirectoryItem,
  type ExplorerRepository,
  type ExplorerSource,
  type FolderToRead,
  type OpenExternalEntry,
  type RowPlace,
  type TreeNode,
} from '../../model/explorer'
import { ChangesContext } from '../../model/changes'
import { NameDialog } from '../name-dialog/name-dialog'
import { ExplorerTree, type RowActions } from './explorer-tree'
import { TrashDialog } from './trash-dialog'
import { errorText, useClipboardCopy } from '@/shared/lib'

interface ExplorerViewProps {
  platform: Platform
  externalEntryApps?: ExternalEntryApps
  onOpenExternalEntry?: OpenExternalEntry
  /** The accessible name of the tree. */
  label: string
  repositories: ExplorerRepository[]
  onFindInFolder?: (worktree: string, folder: string) => void
  onMove?: ExplorerSource['renameEntry']
  source: ExplorerSource
  /**
   * The ids of the nodes that are open at the start. Without them, each
   * repository and its current worktree open when they appear.
   */
  defaultExpanded?: string[]
  /** Opens a file, in preview or as a normal tab (`ExplorerTree`). */
  onOpenFile?: (id: string, preview: boolean) => void
  /** Tells the id and the kind of each row that the user selects. */
  onSelect?: (id: string, kind: TreeNode['kind']) => void
  /** Opens a folder in the external terminal, from the menu of its row. */
  onOpenInTerminal?: (worktree: string, path: string) => void
  /** Takes a repository away from the workspace, from the menu of its row. */
  onRemoveRepository?: (repository: ExplorerRepository) => void
  /**
   * A folder of a worktree, or the worktree for an empty path, to show and
   * focus, as a file link of a terminal asks, or a file (`kind`), as Reveal
   * in Explorer of a tab asks; `at` is new for each request.
   */
  reveal?: { worktree: string; path: string; kind?: 'file'; at: number }
  /** Tells that the row of `reveal` took the focus. */
  onRevealed?: () => void
}

/** The ids that open by default for a repository that appears. */
function opened(repository: ExplorerRepository) {
  return [
    repositoryNodeId(repository),
    ...repository.worktrees
      .filter((worktree) => worktree.current)
      .map((worktree) => worktreeNodeId(worktree.path)),
  ]
}

const folderKey = ({ worktree, path }: FolderToRead) => `${worktree}\0${path}`

/** The question of an action of the menu of a row. */
type Asked =
  | { kind: 'new-file' | 'new-folder' | 'rename'; place: RowPlace }
  | { kind: 'trash'; place: RowPlace }
  | { kind: 'copy' | 'move'; place: RowPlace; from: RowPlace }

const nameOf = (path: string) => path.split('/').at(-1) ?? path

/** The row of an entry, or of its worktree for an empty path. */
const placeNodeId = (worktree: string, folder: string) =>
  folder ? entryNodeId(worktree, folder) : worktreeNodeId(worktree)

/** Refuses a name with a separator: the dialogs ask for one name. */
function oneName(name: string) {
  if (/[/\\]/.test(name)) throw new Error('A name cannot contain / or \\.')
  return name
}

/**
 * The Explorer: the tree of the open repositories. It reads a folder only
 * when the user opens it, and the git status of each worktree, from the
 * source, through the query cache.
 */
export function ExplorerView({
  label,
  platform,
  externalEntryApps,
  onOpenExternalEntry,
  repositories,
  source,
  onMove,
  onFindInFolder,
  defaultExpanded,
  onOpenFile,
  onSelect,
  onOpenInTerminal,
  onRemoveRepository,
  reveal,
  onRevealed,
}: ExplorerViewProps) {
  const journal = useContext(JournalContext)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(defaultExpanded ?? repositories.flatMap(opened)),
  )
  useEffect(() => {
    if (journal) {
      journal.expand([...expanded])
    }
  }, [expanded, journal])
  // A repository that appears later opens with its current worktree.
  const [known, setKnown] = useState(repositories)
  if (known !== repositories) {
    setKnown(repositories)
    if (journal || !defaultExpanded) {
      const before = new Set(known.map(repositoryNodeId))
      const added = repositories.filter(
        (repository) => !before.has(repositoryNodeId(repository)),
      )
      if (added.length > 0)
        setExpanded(new Set([...expanded, ...added.flatMap(opened)]))
    }
  }
  // A folder to reveal opens with its repository, its worktree, and each
  // folder above it, also when the view mounts for it. A file to reveal
  // opens each folder above it.
  const [revealed, setRevealed] = useState<number>()
  if (reveal && reveal.at !== revealed) {
    setRevealed(reveal.at)
    const { worktree, path } = reveal
    const repository = repositories.find((candidate) =>
      candidate.worktrees.some((tree) => tree.path === worktree),
    )
    const names = path ? path.split('/') : []
    if (reveal.kind === 'file') names.pop()
    setExpanded(
      new Set([
        ...expanded,
        ...(repository ? [repositoryNodeId(repository)] : []),
        worktreeNodeId(worktree),
        ...names.map((_, index) =>
          entryNodeId(worktree, names.slice(0, index + 1).join('/')),
        ),
      ]),
    )
  }

  // Each read watches its worktree first, so that no change is lost.
  const changes = useContext(ChangesContext)
  const statuses = useQueries({
    queries: repositories
      .filter((repository) => repository.git)
      .flatMap((repository) => repository.worktrees)
      .map((worktree) => ({
        queryKey: ['explorer', source.id, 'status', worktree.path],
        queryFn: async () => {
          await changes?.watch(worktree.path)
          return source.readStatus(worktree.path)
        },
      })),
  })
  const gitWorktrees = repositories
    .filter((repository) => repository.git)
    .flatMap((repository) => repository.worktrees.map(({ path }) => path))

  // The folders to read are the open ones that the tree reaches; the tree
  // reaches more of them after each answer. A folder that the cache already
  // has counts at once, so a deep branch that opens again takes one pass.
  const queryClient = useQueryClient()
  const directory = (folder: FolderToRead) =>
    directoryQuery(source, changes, folder.worktree, folder.path)
  const [wanted, setWanted] = useState<FolderToRead[]>([])
  const folders = useQueries({ queries: wanted.map(directory) })
  const read = new Map<string, DirectoryItem[] | undefined>(
    wanted.map((folder, index) => [folderKey(folder), folders[index]?.data]),
  )
  const reached: FolderToRead[] = []
  const { nodes } = buildTree(
    repositories,
    expanded,
    (worktree, path) => {
      const folder = { worktree, path }
      reached.push(folder)
      return (
        read.get(folderKey(folder)) ??
        queryClient.getQueryData<DirectoryItem[]>(directory(folder).queryKey)
      )
    },
    (worktree) => statuses[gitWorktrees.indexOf(worktree)]?.data,
  )
  const reachedKeys = reached.map(folderKey).join('\0')
  if (reachedKeys !== wanted.map(folderKey).join('\0')) setWanted(reached)

  // Changes ask first. Local actions open immediately and report errors.
  const [asked, setAsked] = useState<Asked>()
  const [openError, setOpenError] = useState<string>()
  const target = useRef<string | undefined>(undefined)
  const external = (action: ExternalAction) =>
    onOpenExternalEntry &&
    ((place: RowPlace) => {
      const entry = { worktree: place.worktree, path: place.path }
      void onOpenExternalEntry(entry, action).catch((error: unknown) => {
        target.current = place.path
          ? entryNodeId(place.worktree, place.path)
          : worktreeNodeId(place.worktree)
        setOpenError(errorText(error))
      })
    })
  const paths = useClipboardCopy()
  const [clipboard, setClipboard] = useState<{
    mode: 'copy' | 'cut'
    place: RowPlace
  }>()
  function clearSource(worktree: string, path: string) {
    setClipboard((current) => {
      const from = current?.place
      return from?.worktree === worktree &&
        (from.path === path || from.path.startsWith(path + '/'))
        ? undefined
        : current
    })
  }
  const ask =
    (kind: 'new-file' | 'new-folder' | 'rename' | 'trash') =>
    (place: RowPlace) =>
      setAsked({ kind, place })
  const actions: RowActions = {
    newFile: source.createFile && ask('new-file'),
    newFolder: source.createDirectory && ask('new-folder'),
    copy:
      source.copyEntry && ((place) => setClipboard({ mode: 'copy', place })),
    cut:
      source.renameEntry && ((place) => setClipboard({ mode: 'cut', place })),
    cutId:
      clipboard?.mode === 'cut'
        ? entryNodeId(clipboard.place.worktree, clipboard.place.path)
        : undefined,
    cancel: clipboard && (() => setClipboard(undefined)),
    canPaste:
      clipboard &&
      ((place) =>
        canTransfer(clipboard.place, place, clipboard.mode === 'cut')),
    paste:
      clipboard &&
      ((place) =>
        setAsked({
          kind: clipboard.mode === 'cut' ? 'move' : 'copy',
          from: clipboard.place,
          place,
        })),
    copyPath: (place, relative) => {
      target.current = placeNodeId(place.worktree, place.path)
      paths.copy(
        relative
          ? place.path
          : displayPath(childPath(place.worktree, place.path)),
      )
    },
    findInFolder:
      onFindInFolder && ((place) => onFindInFolder(place.worktree, place.path)),
    move:
      source.renameEntry &&
      ((from, place) => {
        if (canTransfer(from, place, true))
          setAsked({ kind: 'move', from, place })
      }),
    rename: source.renameEntry && ask('rename'),
    trash: source.deleteEntry && ask('trash'),
    openInApp: external('open'),
    openWith:
      onOpenExternalEntry &&
      ((place) =>
        openWithItem(
          platform,
          { worktree: place.worktree, path: place.path },
          externalEntryApps,
          (action) => external(action)?.(place),
        )),
    reveal: external('reveal'),
    openInTerminal:
      onOpenInTerminal &&
      ((place) => onOpenInTerminal(place.worktree, place.path)),
    removeRepository:
      onRemoveRepository &&
      ((id) => {
        const repository = repositories.find(
          (candidate) => repositoryNodeId(candidate) === id,
        )
        if (repository) onRemoveRepository(repository)
      }),
  }
  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: ['explorer', source.id] })
  // After an action, the focus goes to its row, or to the row with the tab
  // stop of the tree when the row is gone.
  const area = useRef<HTMLDivElement>(null)
  const rowFocus = () => {
    const rows = [
      ...(area.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ??
        []),
    ]
    return (
      rows.find((row) => row.dataset.nodeId === target.current) ??
      rows.find((row) => row.tabIndex === 0)
    )
  }
  /** Shows a folder open, so that its new entry shows. */
  const open = (worktree: string, folder: string) =>
    setExpanded(new Set([...expanded, placeNodeId(worktree, folder)]))

  async function submit(name: string) {
    if (!asked || asked.kind === 'trash') return
    const { place } = asked
    const { worktree } = place
    const folder =
      asked.kind === 'rename'
        ? folderOf({ ...place, kind: 'file' })
        : folderOf(place)
    const path = joinPath(folder, oneName(name))
    if (asked.kind === 'new-file') await source.createFile?.(worktree, path)
    else if (asked.kind === 'new-folder')
      await source.createDirectory?.(worktree, path)
    else if (asked.kind === 'copy')
      await source.copyEntry?.(worktree, asked.from.path, path)
    else {
      const from = asked.kind === 'move' ? asked.from.path : place.path
      await (onMove ?? source.renameEntry)?.(worktree, from, path)
      clearSource(worktree, from)
    }
    if (asked.kind !== 'rename') open(worktree, folder)
    await readAgain()
    target.current = entryNodeId(worktree, path)
    if (asked.kind === 'new-file') onOpenFile?.(target.current, false)
  }

  const pending = repositories.flatMap(({ pending, project }) =>
    project ? (pending ?? []).map((path) => ({ project, path })) : [],
  )
  const [selected, select] = useState<string>()
  const [approving, setApproving] = useState(false)
  const candidate = pending.find((item) => item.path === selected)
  async function approve() {
    const approveWorktree = source.approveWorktree
    if (!candidate || !approveWorktree || approving) return
    setApproving(true)
    await Promise.resolve()
      .then(() => approveWorktree(candidate.project, candidate.path))
      .then(() =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
          queryClient.invalidateQueries({
            queryKey: ['engine', 'open', candidate.project],
          }),
        ]),
      )
      .catch((error: unknown) => setOpenError(errorText(error)))
      .finally(() => {
        setApproving(false)
        select(undefined)
      })
  }

  const naming = asked && asked.kind !== 'trash' ? asked : undefined
  const transfer = naming && 'from' in naming ? naming : undefined
  const original = transfer ? nameOf(transfer.from.path) : ''
  const sameFolder =
    transfer &&
    folderOf({ ...transfer.from, kind: 'file' }) === folderOf(transfer.place)
  const dot = transfer?.from.kind === 'file' ? original.lastIndexOf('.') : -1
  const stem = dot > 0 ? dot : original.length
  const suggestion = sameFolder
    ? original.slice(0, stem) + ' copy' + original.slice(stem)
    : original
  const action =
    transfer?.kind === 'copy'
      ? 'Paste'
      : transfer
        ? 'Move'
        : naming?.kind === 'rename'
          ? 'Rename'
          : 'Create'
  return (
    <>
      {source.approveWorktree && pending.length > 0 && (
        <div className="px-2 py-1">
          <ChoiceButton
            label="External worktrees"
            className="w-full"
            value={`Open linked worktree… (${pending.length})`}
            options={pending.map(({ path }) => ({
              id: path,
              name: displayPath(path),
            }))}
            choose={select}
          />
        </div>
      )}
      <Dialog
        open={!!candidate}
        onOpenChange={(next) => {
          if (!next && !approving) select(undefined)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open linked worktree?</DialogTitle>
            <DialogDescription>
              Open {candidate && displayPath(candidate.path)} and remember this
              path for {candidate && displayPath(candidate.project)} on this
              engine. Files will appear in Explorer and Search.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={approving}
              onClick={() => select(undefined)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={approving}
              onClick={() => void approve()}
            >
              Open worktree
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div ref={area} className="contents">
        <ExplorerTree
          label={label}
          platform={platform}
          nodes={nodes}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpenFile={onOpenFile}
          onSelect={onSelect}
          actions={actions}
          reveal={reveal && placeNodeId(reveal.worktree, reveal.path)}
          onRevealed={onRevealed}
        />
      </div>
      <Dialog
        open={openError !== undefined || paths.failed !== undefined}
        onOpenChange={(next) => {
          if (!next) {
            setOpenError(undefined)
            paths.reset()
          }
        }}
      >
        <DialogContent finalFocus={() => rowFocus() ?? true}>
          <DialogHeader>
            <DialogTitle>
              {paths.failed === undefined
                ? 'Could not open the item'
                : 'Could not copy the path'}
            </DialogTitle>
            <DialogDescription>{paths.failed ?? openError}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
      <NameDialog
        open={naming !== undefined}
        onOpenChange={(next) => {
          if (!next) setAsked(undefined)
        }}
        title={
          transfer
            ? action +
              ' ' +
              nameOf(transfer.from.path) +
              ' into ' +
              (folderOf(transfer.place) || 'worktree')
            : naming?.kind === 'new-file'
              ? 'New file'
              : naming?.kind === 'new-folder'
                ? 'New folder'
                : `Rename ${naming ? nameOf(naming.place.path) : ''}`
        }
        action={action}
        initialName={
          transfer
            ? suggestion
            : naming?.kind === 'rename'
              ? nameOf(naming.place.path)
              : ''
        }
        onSubmit={submit}
        finalFocus={rowFocus}
      />
      <TrashDialog
        name={asked?.kind === 'trash' ? nameOf(asked.place.path) : undefined}
        onConfirm={async () => {
          if (asked?.kind !== 'trash') return
          await source.deleteEntry?.(asked.place.worktree, asked.place.path)
          clearSource(asked.place.worktree, asked.place.path)
          target.current = undefined
          await readAgain()
        }}
        onDone={() => setAsked(undefined)}
        finalFocus={rowFocus}
      />
    </>
  )
}
