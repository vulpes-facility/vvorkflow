import { FolderOpen } from 'lucide-react'
import type { ComponentProps } from 'react'
import { absoluteName } from '@/shared/lib'
import { Button, EmptyState, ErrorMark } from '@/shared/ui'
import { displayPath } from '../../model/display-path'
import {
  entryOfNodeId,
  worktreeOfNode,
  type ExplorerRepository,
  type ExplorerSource,
} from '../../model/explorer'
import type { Notice } from '../../model/notices'
import { commandName } from '../../model/shortcuts'
import { folderOfRow, type SaveFolder } from '../../model/untitled'
import type { TabOpener } from '../editor-area/tab-opener'
import { KeptSideState, type KeptSide } from '../side-bar/kept-side-state'
import { ExplorerView } from './explorer-view'

type ViewProps = ComponentProps<typeof ExplorerView>

interface ExplorerSectionProps {
  /** The projects that did not open, with the reason of each one. */
  errors: readonly { project: string; message: string }[]
  explorer?: ExplorerSource
  repositories: ExplorerRepository[]
  /** The key of the workspace, and the state of the view that it keeps. */
  kept: { key?: string; read: () => KeptSide | undefined }
  platform: ViewProps['platform']
  remoteTransfers?: ViewProps['remoteTransfers']
  externalEntryApps?: ViewProps['externalEntryApps']
  onOpenExternalEntry?: ViewProps['onOpenExternalEntry']
  /** The folders that the stories expand, in place of the kept state. */
  expandedPaths?: string[]
  reveal?: ViewProps['reveal']
  onRevealed: () => void
  onFindInFolder?: ViewProps['onFindInFolder']
  onMove: NonNullable<ViewProps['onMove']>
  onWorktree?: ViewProps['onWorktree']
  onMoveProject?: ViewProps['onMoveProject']
  onRemoveRepository?: ViewProps['onRemoveRepository']
  onOpenInTerminal?: ViewProps['onOpenInTerminal']
  /** The user chose a row: its worktree, and the folder for a save. */
  onSelect: (worktree: string | undefined, folder?: SaveFolder) => void
  /** The tabs open the files of the engine; else a row only tells its open. */
  opener?: TabOpener
  /** Tells the open of the row `id`, as the stories record it. */
  onOpened?: (id: string) => void
  onNotice: (notice?: Notice) => void
  /** Opens a folder, from the empty state. */
  onOpenFolder?: () => void
}

/**
 * The Explorer view of the side bar: the projects that did not open, and the
 * tree of the worktrees, or the empty state with Open folder.
 */
export function ExplorerSection({
  errors,
  explorer,
  repositories,
  kept,
  expandedPaths,
  onSelect,
  opener,
  onOpened,
  onNotice,
  onOpenFolder,
  ...view
}: ExplorerSectionProps) {
  return (
    <>
      {errors.length > 0 && (
        <ul aria-label="Projects that did not open" className="py-1">
          {errors.map(({ project, message }) => {
            const name = absoluteName(project)
            return (
              <li
                key={project}
                className="flex min-h-6 items-center gap-1 px-3 text-ui text-muted-foreground"
              >
                <span className="min-w-0 truncate" title={displayPath(project)}>
                  {name}
                </span>
                <ErrorMark label={`${name} did not open`} message={message} />
              </li>
            )
          })}
        </ul>
      )}
      {explorer && repositories.length > 0 ? (
        <KeptSideState key={kept.key} read={kept.read}>
          {(state) => (
            <ExplorerView
              {...view}
              label="Explorer"
              repositories={repositories}
              source={explorer}
              defaultExpanded={expandedPaths ?? state?.expanded}
              onSelect={(id, kind) => {
                const worktree = worktreeOfNode(id, repositories)
                onSelect(
                  worktree,
                  worktree === undefined
                    ? undefined
                    : folderOfRow(worktree, entryOfNodeId(id)?.path, kind),
                )
              }}
              onOpenFiles={
                opener && ((files, at, zone) => opener.dropped(files, at, zone))
              }
              onDropRefused={(message) =>
                onNotice({
                  source: 'Files',
                  message,
                  level: 'action',
                  dismiss: () => onNotice(undefined),
                })
              }
              // Open to the side shows wherever Open shows: both open tabs
              // only with the files of the engine, and both tell each open.
              onOpenToSide={(ids) => {
                const files = ids.flatMap((id) => entryOfNodeId(id) ?? [])
                opener?.toSide(files)
                for (const id of ids) onOpened?.(id)
              }}
              onOpenFile={(id, open) => {
                const entry = entryOfNodeId(id)
                if (entry) opener?.file(entry.worktree, entry.path, open)
                onOpened?.(id)
              }}
            />
          )}
        </KeptSideState>
      ) : (
        <EmptyState icon={FolderOpen} title="No project open">
          {onOpenFolder && (
            <Button size="sm" onClick={onOpenFolder}>
              {commandName('open-folder')}
            </Button>
          )}
        </EmptyState>
      )}
    </>
  )
}
