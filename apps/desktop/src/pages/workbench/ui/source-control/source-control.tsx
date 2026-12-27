import { displayPath } from '../../model/display-path'
import { ChoiceButton } from '../command-palette/command-palette'
import { useState } from 'react'
import { GitBranch, Minus, Plus, RefreshCw, FileCode } from 'lucide-react'
import { FileTypeIcon } from '@/shared/file-icon'
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  IconButton,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/shared/ui'
import type { ExplorerWorktree } from '../../model/explorer'
import {
  useSourceControl,
  canRun,
  type GitCommand,
  type GitSource,
} from '../../model/source-control'
import { SideBarSection } from '../side-bar/side-bar-section'
import { localKey } from '../../model/command-input'
import {
  clickOpen,
  isMenuKey,
  openRowMenu,
  type RowOpen,
} from '../../model/row-open'
import { PathMenuItems } from '../path-menu-items'
import { History } from './history'
import { errorText, relativeName } from '@/shared/lib'

interface Props {
  source: GitSource
  trees: ExplorerWorktree[]
  active?: string
  dirty: (tree: string, path: string) => boolean
  /**
   * Opens the changes of a file in a comparison, such as `staged` or
   * `working`, or else the file, in the way of a row of a side bar view
   * (`RowOpen`).
   */
  open: (tree: string, path: string, way: RowOpen, comparison?: string) => void
}
export function SourceControl({ trees, active, ...props }: Props) {
  const [choice, select] = useState<string>()
  const selected =
    trees.find((t) => t.path === choice)?.path ??
    trees.find((t) => t.path === active)?.path ??
    trees.find((t) => t.current)?.path ??
    trees[0]!.path
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 pt-2 text-ui">
      {trees.length > 1 && (
        <div className="px-3">
          <ChoiceButton
            label="Git worktree"
            value={selected}
            choose={select}
            options={trees.map(({ path }) => ({
              id: path,
              name: displayPath(path),
            }))}
          />
        </div>
      )}
      <Changes key={selected} {...props} tree={selected} />
    </div>
  )
}

const status: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  U: 'Conflict',
  T: 'Type changed',
  '?': 'Untracked',
}
const labels = {
  stage: 'Stage',
  unstage: 'Unstage',
}
/** Whether a change deletes its file, which then has no file to open. */
const isDeleted = (change: { index: string; working: string }) =>
  change.working === 'D' || (change.index === 'D' && !change.working)
/** The comparison of the changes of the menu. */
const changes = ({ index }: { index: boolean }) =>
  index ? ('staged' as const) : ('working' as const)
function Changes({
  tree,
  source,
  dirty,
  open,
}: Omit<Props, 'trees' | 'active'> & { tree: string }) {
  const { git, run, busy, problem } = useSourceControl(source, tree, dirty)
  const [message, write] = useState('')
  const [review, confirm] = useState<GitCommand>()
  // The change of the open menu, and its button, which gets the focus back.
  const [menu, setMenu] = useState<{
    path: string
    index: boolean
    deleted: boolean
    element: HTMLElement
  }>()
  const state = git.data
  const refresh = (
    <IconButton
      icon={RefreshCw}
      label="Refresh changes"
      disabled={busy || git.isFetching}
      onClick={() => void git.refetch()}
    />
  )
  if (!state)
    return (
      <div className="flex items-center justify-between gap-1 px-3">
        <p role="status">
          {git.error ? errorText(git.error) : 'Reading changes…'}
        </p>
        {refresh}
      </div>
    )
  const command = (action: GitCommand['action'], value: string) => ({
    action,
    value,
    expected: state.revision,
  })
  const commit = command('commit', message)
  const branch = state.branch || 'HEAD'
  const staged = state.changes.filter((c) => c.index)
  const working = state.changes.filter((c) => c.working)
  const list = (index: boolean, items: typeof staged) => {
    const group = changes({ index })
    return (
      <SideBarSection
        title={index ? 'Staged Changes' : 'Changes'}
        count={items.length}
      >
        <ContextMenu>
          <ContextMenuTrigger
            className="px-3"
            // The menu is about the change under the pointer, or the change
            // with the focus for the keys.
            onContextMenuCapture={(event) => {
              const row = (event.target as Element).closest<HTMLElement>(
                '[data-change]',
              )
              const item = items.find(
                ({ path }) => path === row?.dataset.change,
              )
              const element = row?.querySelector<HTMLElement>('[data-open]')
              if (!item || !element) {
                event.stopPropagation()
                event.preventDefault()
                return
              }
              setMenu({
                path: item.path,
                index,
                deleted: isDeleted(item),
                element,
              })
            }}
          >
            {items.map((item) => {
              const { path } = item
              const code = index ? item.index : item.working
              const action = index ? 'unstage' : 'stage'
              const deleted = isDeleted(item)
              return (
                <div
                  key={path}
                  data-change={path}
                  className="flex min-h-7 items-center gap-1 rounded-sm hover:bg-hover"
                >
                  <span
                    title={status[code]}
                    className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground"
                  >
                    {code}
                  </span>
                  <FileTypeIcon
                    name={relativeName(path)}
                    className="size-icon-sm"
                  />
                  <button
                    type="button"
                    data-open
                    className="min-h-6 min-w-6 flex-1 truncate text-left focus-visible:outline-ring"
                    title={path}
                    aria-label={
                      (index ? 'Staged diff ' : 'Working diff ') + path
                    }
                    onClick={(event) => {
                      const way = clickOpen(event)
                      if (way) open(tree, path, way, group)
                    }}
                    onDoubleClick={(event) => {
                      if (!event.altKey) open(tree, path, 'keep', group)
                    }}
                    onKeyDown={(event) => {
                      if (
                        !isMenuKey(event) ||
                        !localKey(event.nativeEvent, event.key === 'F10')
                      )
                        return
                      const row = event.currentTarget.closest('[data-change]')
                      if (row) openRowMenu(row)
                      event.preventDefault()
                    }}
                  >
                    {path}
                  </button>
                  {!deleted && (
                    <IconButton
                      icon={FileCode}
                      label={'Open file ' + path}
                      onClick={() => open(tree, path, 'keep')}
                    />
                  )}
                  <IconButton
                    label={labels[action] + ' ' + path}
                    icon={index ? Minus : Plus}
                    disabled={busy}
                    onClick={() => void run(command(action, path))}
                  />
                </div>
              )
            })}
          </ContextMenuTrigger>
          <ContextMenuContent
            finalFocus={() => (menu?.element.isConnected ? menu.element : null)}
          >
            {menu && (
              <>
                <ContextMenuItem
                  onClick={() => open(tree, menu.path, 'keep', changes(menu))}
                >
                  Open changes
                </ContextMenuItem>
                <ContextMenuItem
                  onClick={() => open(tree, menu.path, 'side', changes(menu))}
                >
                  Open changes to the side
                </ContextMenuItem>
                {!menu.deleted && (
                  <ContextMenuItem
                    onClick={() => open(tree, menu.path, 'keep')}
                  >
                    Open file
                  </ContextMenuItem>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem
                  disabled={busy}
                  onClick={() =>
                    void run(
                      command(menu.index ? 'unstage' : 'stage', menu.path),
                    )
                  }
                >
                  {labels[menu.index ? 'unstage' : 'stage']}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <PathMenuItems
                  worktree={tree}
                  path={menu.path}
                  reveal={!menu.deleted}
                />
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
      </SideBarSection>
    )
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-1 px-3">
        <GitBranch aria-hidden className="size-icon-sm shrink-0" />
        <span className="sr-only">Current branch</span>
        <span className="min-w-0 flex-1 truncate font-medium" title={branch}>
          {branch}
        </span>
        {refresh}
      </div>
      <textarea
        rows={2}
        aria-label="Commit message"
        placeholder="Commit message"
        disabled={busy}
        value={message}
        onChange={(e) => write(e.target.value)}
        className="mx-3 min-w-0 resize-y rounded-md border border-input bg-editor px-2 py-1 focus-visible:outline-ring"
      />
      <Button
        size="sm"
        className="mx-3"
        disabled={busy || !canRun(state, commit)}
        onClick={() => confirm(commit)}
      >
        Commit staged ({staged.length})
      </Button>
      {(problem || git.error) && (
        <p role="alert" className="px-3 text-xs wrap-anywhere text-destructive">
          {problem || git.error?.message}
        </p>
      )}
      {state.changes.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">No changes</p>
      ) : (
        <>
          {list(true, staged)}
          {list(false, working)}
        </>
      )}
      <Dialog
        open={!!review}
        onOpenChange={(value) => {
          if (!value && !busy) confirm(undefined)
        }}
      >
        <DialogContent>
          <DialogTitle className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pr-6">
            <span>Commit</span>
            <span className="inline-flex min-w-0 items-center gap-1.5 font-mono font-normal">
              <GitBranch aria-hidden className="size-icon-sm shrink-0" />
              {branch}
            </span>
          </DialogTitle>
          <DialogDescription className="grid gap-1">
            <span>Only staged changes will be committed.</span>
            <span className="text-xs">{displayPath(tree)}</span>
          </DialogDescription>
          {review && (
            <div className="max-h-64 overflow-auto text-ui">
              <p className="mb-2 whitespace-pre-wrap">{review.value}</p>
              {staged.map((c) => (
                <p key={c.path}>{c.path}</p>
              ))}
            </div>
          )}
          {review && !canRun(state, review) && (
            <p role="alert">Changes have been updated. Review them again.</p>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => confirm(undefined)}
            >
              Cancel
            </Button>
            {review && (
              <Button
                disabled={busy || !canRun(state, review)}
                onClick={async () => {
                  if (await run(review)) write('')
                  confirm(undefined)
                }}
              >
                {busy ? 'Committing…' : 'Commit'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <History
        tree={tree}
        head={state.head}
        source={source}
        open={(tree, path, comparison) => open(tree, path, 'keep', comparison)}
      />
    </>
  )
}
