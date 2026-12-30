import type { RowMove, WorktreeAction } from '../../model/explorer-layout'
import { explorerOrder } from '../../model/explorer-order'
import { displayPath, childPath } from '../../model/display-path'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { JournalContext } from '../../model/workspace-journal'
import { useContext, useRef, useState, useEffect } from 'react'
import type { Platform } from '@/shared/lib'
import { type ExternalAction, type ExternalEntryApps } from '@/shared/api'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui'
import {
  buildTree,
  directoryQuery,
  statusQuery,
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
import { ChangesContext, useWorktreeWatches } from '../../model/changes'
import type { RowOpen } from '../../model/row-open'
import { NameDialog } from '../name-dialog/name-dialog'
import {
  ExplorerTree,
  type ExplorerTreeProps,
  type RowActions,
} from './explorer-tree'
import { TrashDialog } from './trash-dialog'
import { useExplorerTransfer } from './use-explorer-transfer'
import type { RemoteTransfers } from '../../model/remote-transfers'
import { errorText, useActiveEngine, useClipboardCopy } from '@/shared/lib'
import { engineKeys } from '../../model/query-keys'
import { relativeName } from '@/shared/lib'

interface ExplorerViewProps {
  remoteTransfers?: RemoteTransfers
  platform: Platform
  externalEntryApps?: ExternalEntryApps
  onOpenExternalEntry?: OpenExternalEntry
  /** The accessible name of the tree. */
  label: string
  repositories: ExplorerRepository[]
  onWorktree?: (repo: ExplorerRepository, action: WorktreeAction) => void
  onMoveProject?: (move: RowMove) => void
  onFindInFolder?: (worktree: string, folder: string) => void
  onMove?: ExplorerSource['renameEntry']
  source: ExplorerSource
  /**
   * The ids of the nodes that are open at the start. Without them, each
   * repository and its current worktree open when they appear.
   */
  defaultExpanded?: string[]
  /** Opens a file in the way of the open of its row (`ExplorerTree`). */
  onOpenFile?: (id: string, open: RowOpen) => void
  /** Opens files that the user drags to an editor group (`ExplorerTree`). */
  onOpenFiles?: ExplorerTreeProps['onOpenFiles']
  /** Tells why a drop on a terminal pastes nothing (`ExplorerTree`). */
  onDropRefused?: ExplorerTreeProps['onDropRefused']
  /** Opens several files to the side (`ExplorerTree`). */
  onOpenToSide?: (ids: string[]) => void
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
interface Asked {
  kind: 'new-file' | 'new-folder' | 'rename'
  place: RowPlace
}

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
 * when the user opens it, and the git status of each expanded worktree, from the
 * source, through the query cache.
 */
export function ExplorerView({
  label,
  remoteTransfers,
  platform,
  externalEntryApps,
  onOpenExternalEntry,
  repositories,
  onWorktree,
  onMoveProject,
  source,
  onMove,
  onFindInFolder,
  defaultExpanded,
  onOpenFile,
  onOpenFiles,
  onDropRefused,
  onOpenToSide,
  onSelect,
  onOpenInTerminal,
  onRemoveRepository,
  reveal,
  onRevealed,
}: ExplorerViewProps) {
  const journal = useContext(JournalContext)
  const [showing, setShowing] = useState<ReadonlySet<string>>(() => new Set())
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
    if (showing.size) {
      const remaining = new Set(
        repositories
          .filter(
            (repo) =>
              showing.has(repositoryNodeId(repo)) &&
              repo.worktrees.some((tree) => tree.hidden),
          )
          .map(repositoryNodeId),
      )
      if (showing.size !== remaining.size) setShowing(remaining)
    }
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
  const hiddenReveal =
    reveal &&
    repositories.find((repo) =>
      repo.worktrees.some(
        (tree) => tree.path === reveal.worktree && tree.hidden,
      ),
    )
  if (reveal && reveal.at !== revealed) {
    setRevealed(reveal.at)
    const { worktree, path } = reveal
    const repository = repositories.find((candidate) =>
      candidate.worktrees.some((tree) => tree.path === worktree),
    )
    if (hiddenReveal)
      setShowing(new Set([...showing, repositoryNodeId(hiddenReveal)]))
    const names = !hiddenReveal && path ? path.split('/') : []
    if (reveal.kind === 'file') names.pop()
    setExpanded(
      new Set([
        ...expanded,
        ...(repository ? [repositoryNodeId(repository)] : []),
        ...(hiddenReveal ? [] : [worktreeNodeId(worktree)]),
        ...names.map((_, index) =>
          entryNodeId(worktree, names.slice(0, index + 1).join('/')),
        ),
      ]),
    )
  }

  // The directory can show before the watch and the change marks.
  const changes = useContext(ChangesContext)
  const engine = useActiveEngine()
  const visibleTrees = repositories.flatMap((repo) =>
    expanded.has(repositoryNodeId(repo))
      ? repo.worktrees
          .filter(
            (tree) => !tree.hidden && expanded.has(worktreeNodeId(tree.path)),
          )
          .map((tree) => ({ path: tree.path, git: repo.git }))
      : [],
  )
  useWorktreeWatches(
    changes,
    visibleTrees.map((tree) => tree.path),
  )
  const gitWorktrees = visibleTrees
    .filter((tree) => tree.git)
    .map((tree) => tree.path)
  const statuses = useQueries({
    queries: gitWorktrees.map((path) =>
      statusQuery(engine, source, changes, path),
    ),
  })

  // The folders to read are the open ones that the tree reaches; the tree
  // reaches more of them after each answer. A folder that the cache already
  // has counts at once, so a deep branch that opens again takes one pass.
  const queryClient = useQueryClient()
  const directory = (folder: FolderToRead) =>
    directoryQuery(engine, source, changes, folder.worktree, folder.path)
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
    showing,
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
  const readAgain = () =>
    queryClient.invalidateQueries({
      queryKey: engineKeys.explorer(engine, source.id),
    })
  const open = (worktree: string, folder: string) =>
    setExpanded(
      (current) => new Set([...current, placeNodeId(worktree, folder)]),
    )
  const transfer = useExplorerTransfer(source, onMove, async (destination) => {
    if (destination)
      open(destination.worktree, folderOf({ ...destination, kind: 'file' }))
    await readAgain()
    target.current =
      destination && entryNodeId(destination.worktree, destination.path)
  })
  const ask = (kind: Asked['kind']) => (place: RowPlace) =>
    setAsked({ kind, place })
  const actions: RowActions = {
    ...transfer.actions,
    order: explorerOrder(repositories, showing, onMoveProject, onWorktree),
    visibility:
      onWorktree &&
      ((node) => {
        if (node.kind === 'repository') {
          const next = new Set(showing)
          if (node.showingHidden) next.delete(node.id)
          else {
            next.add(node.id)
            setExpanded((current) => new Set([...current, node.id]))
          }
          setShowing(next)
          return
        }
        for (const repo of repositories) {
          const tree = repo.worktrees.find(
            (row) => worktreeNodeId(row.path) === node.id,
          )
          if (tree) {
            onWorktree(repo, {
              kind: 'visibility',
              path: tree.path,
              hidden: !tree.hidden,
            })
            return
          }
        }
      }),
    remoteTransfers,
    newFile: source.createFile && ask('new-file'),
    newFolder: source.createDirectory && ask('new-folder'),
    copyPath: (places, relative) => {
      target.current = undefined
      paths.copy(
        places
          .map((place) =>
            relative
              ? place.path
              : displayPath(childPath(place.worktree, place.path)),
          )
          .filter(Boolean)
          .join('\n'),
      )
    },
    findInFolder:
      onFindInFolder && ((place) => onFindInFolder(place.worktree, place.path)),
    rename: source.renameEntry && ask('rename'),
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
  async function submit(name: string, signal: AbortSignal) {
    if (transfer.naming) return transfer.submit(oneName(name), signal)
    if (!asked) return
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
    else {
      await (onMove ?? source.renameEntry)?.(worktree, place.path, path)
      transfer.clearSources([place])
    }
    if (asked.kind !== 'rename') open(worktree, folder)
    await readAgain()
    target.current = entryNodeId(worktree, path)
    if (asked.kind === 'new-file') onOpenFile?.(target.current, 'keep')
  }

  const { naming, trash } = transfer
  const action =
    naming?.kind === 'copy'
      ? 'Paste'
      : naming
        ? 'Move'
        : asked?.kind === 'rename'
          ? 'Rename'
          : 'Create'
  return (
    <>
      <div ref={area} className="contents">
        <ExplorerTree
          label={label}
          platform={platform}
          nodes={nodes}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpenFile={onOpenFile}
          onOpenToSide={onOpenToSide}
          onSelect={onSelect}
          actions={actions}
          onOpenFiles={onOpenFiles}
          onDropRefused={onDropRefused}
          reveal={
            reveal &&
            placeNodeId(reveal.worktree, hiddenReveal ? '' : reveal.path)
          }
          onRevealed={onRevealed}
        />
      </div>
      <Dialog
        open={
          openError !== undefined ||
          paths.failed !== undefined ||
          transfer.failure !== undefined
        }
        onOpenChange={(next) => {
          if (!next) {
            setOpenError(undefined)
            paths.reset()
            transfer.dismiss()
          }
        }}
      >
        <DialogContent finalFocus={() => rowFocus() ?? true}>
          <DialogHeader>
            <DialogTitle>
              {transfer.failure !== undefined
                ? 'Could not transfer the items'
                : paths.failed === undefined
                  ? 'Could not open the item'
                  : 'Could not copy the path'}
            </DialogTitle>
            <DialogDescription>
              {transfer.failure ?? paths.failed ?? openError}
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
      <NameDialog
        requestId={
          naming &&
          entryNodeId(naming.items[0]!.worktree, naming.items[0]!.path)
        }
        open={!!(naming || asked)}
        onOpenChange={(next) => {
          if (next) return
          if (naming) transfer.closeName()
          else setAsked(undefined)
        }}
        title={
          naming
            ? action +
              ' ' +
              relativeName(naming.items[0]!.path) +
              ' into ' +
              (folderOf(naming.place) || 'worktree')
            : asked?.kind === 'new-file'
              ? 'New file'
              : asked?.kind === 'new-folder'
                ? 'New folder'
                : `Rename ${asked ? relativeName(asked.place.path) : ''}`
        }
        action={action}
        initialName={
          naming
            ? naming.suggestion
            : asked?.kind === 'rename'
              ? relativeName(asked.place.path)
              : ''
        }
        onSubmit={submit}
        onSkip={transfer.skip}
        finalFocus={rowFocus}
      />
      <TrashDialog
        names={trash?.map(({ path }) =>
          trash.length === 1 ? relativeName(path) : path,
        )}
        onConfirm={transfer.confirmTrash}
        onDone={transfer.closeTrash}
        finalFocus={rowFocus}
      />
    </>
  )
}
