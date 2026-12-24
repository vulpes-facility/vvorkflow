import { displayPath } from '../../model/display-path'
import { ChoiceButton } from '../command-palette/command-palette'
import { useState } from 'react'
import { GitBranch, Minus, Plus, RefreshCw, FileCode } from 'lucide-react'
import { FileTypeIcon } from '@/shared/file-icon'
import {
  Button,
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
import { History } from './history'

interface Props {
  source: GitSource
  trees: ExplorerWorktree[]
  active?: string
  dirty: (tree: string, path: string) => boolean
  open: (tree: string, path: string, comparison?: string) => void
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
function Changes({
  tree,
  source,
  dirty,
  open,
}: Omit<Props, 'trees' | 'active'> & { tree: string }) {
  const { git, run, busy, problem } = useSourceControl(source, tree, dirty)
  const [message, write] = useState('')
  const [review, confirm] = useState<GitCommand>()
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
        <p role="status">{git.error?.message ?? 'Reading changes…'}</p>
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
    const group = index ? 'staged' : 'working'
    return (
      <SideBarSection
        title={index ? 'Staged Changes' : 'Changes'}
        count={items.length}
      >
        <div className="px-3">
          {items.map((item) => {
            const { path } = item
            const code = index ? item.index : item.working
            const action = index ? 'unstage' : 'stage'
            const deleted =
              item.working === 'D' || (item.index === 'D' && !item.working)
            return (
              <div
                key={path}
                className="flex min-h-7 items-center gap-1 rounded-sm hover:bg-hover"
              >
                <span
                  title={status[code]}
                  className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground"
                >
                  {code}
                </span>
                <FileTypeIcon
                  name={path.slice(path.lastIndexOf('/') + 1)}
                  className="size-icon-sm"
                />
                <button
                  type="button"
                  className="min-h-6 min-w-6 flex-1 truncate text-left focus-visible:outline-ring"
                  title={path}
                  aria-label={(index ? 'Staged diff ' : 'Working diff ') + path}
                  onClick={() => open(tree, path, group)}
                >
                  {path}
                </button>
                {!deleted && (
                  <IconButton
                    icon={FileCode}
                    label={'Open file ' + path}
                    onClick={() => open(tree, path)}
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
        </div>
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
      <History tree={tree} head={state.head} source={source} open={open} />
    </>
  )
}
