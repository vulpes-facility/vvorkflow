import { useState } from 'react'
import {
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  FileCode,
  ChevronRight,
  ChevronDown,
} from 'lucide-react'
import {
  Button,
  IconButton,
  Input,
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
import { History } from './history'

interface Props {
  source: GitSource
  trees: ExplorerWorktree[]
  active?: string
  dirty: (tree: string, path?: string) => boolean
  open: (tree: string, path: string, comparison?: string) => void
}
const selectClass =
  'h-8 min-w-0 flex-1 rounded-md border border-input bg-editor px-1 text-ui focus-visible:outline-ring'
export function SourceControl({ trees, active, ...props }: Props) {
  const [choice, select] = useState<string>()
  const selected =
    trees.find((t) => t.path === choice)?.path ??
    trees.find((t) => t.path === active)?.path ??
    trees.find((t) => t.current)?.path ??
    trees[0]!.path
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 px-3 py-2 text-ui">
      {trees.length > 1 && (
        <select
          className={selectClass}
          aria-label="Git worktree"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          {trees.map((tree) => (
            <option key={tree.path} value={tree.path}>
              {tree.path}
            </option>
          ))}
        </select>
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
  commit: 'Commit',
  createBranch: 'Create and switch',
  switchBranch: 'Switch branch',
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
  const [branch, choose] = useState('')
  const [name, rename] = useState('')
  const [creating, create] = useState(false)
  const [review, confirm] = useState<GitCommand>()
  const [branches, setBranches] = useState(false)
  const [collapsed, collapse] = useState({ working: false, staged: false })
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
      <div className="flex items-center justify-between gap-1">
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
  const switchTo = command(
    creating ? 'createBranch' : 'switchBranch',
    creating ? name.trim() : branch,
  )
  const target = review?.action === 'commit' ? state.branch : review?.value
  const staged = state.changes.filter((c) => c.index)
  const working = state.changes.filter((c) => c.working)
  const list = (index: boolean, items: typeof staged) => {
    const group = index ? 'staged' : 'working'
    const Arrow = collapsed[group] ? ChevronRight : ChevronDown
    return (
      <section className="min-w-0">
        <h3>
          <button
            type="button"
            aria-expanded={!collapsed[group]}
            className="mb-1 flex min-h-6 w-full items-center gap-1 font-semibold focus-visible:outline-ring"
            onClick={() =>
              collapse({ ...collapsed, [group]: !collapsed[group] })
            }
          >
            <Arrow aria-hidden className="size-icon-sm" />
            {index ? 'Staged Changes' : 'Changes'}
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
              {items.length}
            </span>
          </button>
        </h3>
        {!collapsed[group] &&
          items.map((item) => {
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
      </section>
    )
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          title={tree}
          aria-expanded={branches}
          aria-label={'Branches on ' + (state.branch || 'HEAD')}
          className="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm font-medium hover:bg-hover focus-visible:outline-ring"
          onClick={() => {
            setBranches(!branches)
            create(false)
          }}
        >
          <GitBranch aria-hidden className="size-icon-sm shrink-0" />
          <span className="truncate">{state.branch || 'HEAD'}</span>
          <ChevronDown aria-hidden className="size-icon-sm shrink-0" />
        </button>
        <IconButton
          label="New branch"
          icon={Plus}
          pressed={creating}
          onClick={() => {
            setBranches(!creating)
            create(!creating)
          }}
          disabled={busy}
        />
        {refresh}
      </div>
      {branches && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {creating ? (
            <Input
              aria-label="New branch name"
              placeholder="Branch name"
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          ) : (
            <select
              aria-label="Local branch"
              className={selectClass}
              value={branch}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Select branch…</option>
              {state.branches
                .filter((b) => b !== state.branch)
                .map((b) => (
                  <option key={b}>{b}</option>
                ))}
            </select>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !canRun(state, switchTo)}
            onClick={() => confirm(switchTo)}
          >
            {creating ? 'Create' : 'Switch'}
          </Button>
        </div>
      )}
      <textarea
        rows={2}
        aria-label="Commit message"
        placeholder="Commit message"
        disabled={busy}
        value={message}
        onChange={(e) => write(e.target.value)}
        className="min-w-0 resize-y rounded-md border border-input bg-editor px-2 py-1 focus-visible:outline-ring"
      />
      <Button
        size="sm"
        disabled={busy || !canRun(state, commit)}
        onClick={() => confirm(commit)}
      >
        Commit staged ({staged.length})
      </Button>
      {(problem || git.error) && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem || git.error?.message}
        </p>
      )}
      {state.changes.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No changes</p>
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
            <span>{review && labels[review.action]}</span>
            <span className="inline-flex min-w-0 items-center gap-1.5 font-mono font-normal wrap-anywhere">
              <GitBranch aria-hidden className="size-icon-sm shrink-0" />
              {target}
            </span>
          </DialogTitle>
          <DialogDescription className="grid gap-1">
            <span>
              {review?.action === 'commit'
                ? 'Only staged changes will be committed.'
                : 'Git will update the files in this worktree.'}
            </span>
            <span className="text-xs wrap-anywhere">{tree}</span>
          </DialogDescription>
          {review?.action === 'commit' && (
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
                  if (await run(review)) {
                    if (review.action === 'commit') write('')
                    else {
                      choose('')
                      rename('')
                      create(false)
                      setBranches(false)
                    }
                  }
                  confirm(undefined)
                }}
              >
                {busy ? 'Working…' : labels[review.action]}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <History tree={tree} head={state.head} source={source} open={open} />
    </>
  )
}
