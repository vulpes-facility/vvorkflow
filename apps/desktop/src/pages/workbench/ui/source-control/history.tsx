import { lanes } from '../../model/graph'
import { Graph } from './graph'
import type { Attribution } from '@/shared/api'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from '@/shared/ui'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitCommitHorizontal,
} from 'lucide-react'
import type { GitSource } from '../../model/source-control'

type Commit = Awaited<ReturnType<GitSource['history']>>[number]
type Lane = ReturnType<typeof lanes>[number]

interface Props {
  source: GitSource
  tree: string
  head: string
  note?: Attribution
  file?: string
  open: (tree: string, path: string, comparison: string) => void
}

/**
 * The recent commits, the commit graph, the revisions of a file, or the
 * history of a line. A commit opens its details in a modal dialog, and the
 * list never moves (docs/conventions/design.md, "Side bar views").
 */
export function History({ source, tree, head, open, note, file }: Props) {
  const [expanded, expand] = useState(true)
  const [base, pick] = useState('')
  const [graph, toggle] = useState(false)
  const filter = note
    ? { path: note.path, line: note.original, commit: note.commit }
    : file
      ? { path: file }
      : { graph }
  const history = useQuery({
    queryKey: ['git', tree, 'history', head, filter],
    enabled: expanded && !!head,
    retry: false,
    staleTime: Infinity,
    queryFn: () => source.history(tree, filter),
  })
  const rows = lanes(history.data ?? [])
  const Arrow = expanded ? ChevronDown : ChevronRight
  return (
    <section className="min-w-0 border-t border-hairline pt-1">
      <h3 className="flex items-center justify-between gap-1">
        <button
          className="flex min-h-7 w-full items-center gap-1 font-semibold focus-visible:outline-ring"
          type="button"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <Arrow aria-hidden className="size-icon-sm" />{' '}
          {note
            ? 'Line history'
            : file
              ? 'File revisions'
              : graph
                ? 'Commit graph'
                : 'Recent Commits'}
        </button>
        {!file && !note && (
          <button
            type="button"
            className="min-h-7 px-1 text-xs hover:bg-hover focus-visible:outline-ring"
            aria-pressed={graph}
            onClick={() => {
              toggle(!graph)
              expand(true)
              pick('')
            }}
          >
            {graph ? 'List' : 'Graph'}
          </button>
        )}
      </h3>
      {base && (
        <button
          type="button"
          className="py-1 text-xs text-muted-foreground hover:underline"
          onClick={() => pick('')}
        >
          Clear comparison base {base.slice(0, 8)}
        </button>
      )}
      {expanded &&
        (!head ? (
          <p className="py-2 text-xs text-muted-foreground">No commits yet</p>
        ) : history.error ? (
          <p role="alert">{history.error.message}</p>
        ) : history.isPending ? (
          <p role="status">Reading history…</p>
        ) : (
          history.data.map((item, i) => (
            <CommitRow
              key={item.commit}
              item={item}
              lane={graph ? rows[i] : undefined}
              current={item.commit === note?.commit}
              base={base}
              pick={pick}
              source={source}
              tree={tree}
              open={open}
            />
          ))
        ))}
    </section>
  )
}

interface CommitProps extends Pick<Props, 'source' | 'tree' | 'open'> {
  item: Commit
  /** The comparison base that the user picked, or an empty string. */
  base: string
  pick: (commit: string) => void
}

const dateTime = (item: Commit) =>
  new Date(item.time * 1000).toLocaleString(undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  })

/** A commit of the list, which opens its details. */
function CommitRow({
  item,
  lane,
  current,
  ...details
}: CommitProps & {
  /** The lanes of the commit graph, when the list shows the graph. */
  lane?: Lane
  /** Whether it is the commit of the line of a line history. */
  current: boolean
}) {
  const when = dateTime(item)
  return (
    <Dialog>
      <DialogTrigger
        className="flex w-full items-start gap-2 rounded-sm px-1 py-1 text-left hover:bg-hover focus-visible:outline-ring aria-[current=true]:bg-accent"
        aria-current={current || undefined}
        title={[item.summary, item.author, when, item.commit].join('\n')}
      >
        {lane ? (
          <Graph row={lane} />
        ) : (
          <GitCommitHorizontal
            aria-hidden
            className="mt-0.5 size-icon-sm shrink-0 text-subtle-foreground"
          />
        )}
        <span className="min-w-0 flex-1">
          {lane && item.refs && (
            <span
              className="block truncate text-xs text-git-added"
              title={item.refs}
            >
              {item.refs}
            </span>
          )}
          <span className="flex items-baseline justify-between gap-3">
            <span className="truncate">{item.summary || '(no message)'}</span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {item.commit.slice(0, 8)}
            </span>
          </span>
          <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
            <span className="truncate">{item.author}</span>
            <time className="shrink-0 tabular-nums">{when}</time>
          </span>
        </span>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <CommitDetails item={item} {...details} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * The details of a commit: its full message, its full SHA, the parents of a
 * merge, the comparison range, and the changed files. A file closes the
 * dialog and opens its diff.
 */
function CommitDetails({ item, base, pick, source, tree, open }: CommitProps) {
  const compare = base && base !== item.commit ? base : undefined
  const files = useQuery({
    queryKey: ['commit-files', tree, item.commit, compare],
    retry: false,
    staleTime: Infinity,
    queryFn: () => source.commitFiles(tree, item.commit, compare),
  })
  const short = (commit: string) => commit.slice(0, 8)
  const from = compare ?? item.parents[0]
  return (
    <>
      <DialogTitle>Commit details</DialogTitle>
      <p className="max-h-48 overflow-auto wrap-anywhere whitespace-pre-wrap select-text">
        {item.message || item.summary || '(no message)'}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Commit</dt>
        <dd className="font-mono break-all select-text">{item.commit}</dd>
        <dt className="text-muted-foreground">Author</dt>
        <dd className="wrap-anywhere">{item.author}</dd>
        <dt className="text-muted-foreground">Date</dt>
        <dd>{dateTime(item)}</dd>
        {item.parents.length > 1 && (
          <>
            <dt className="text-muted-foreground">Merge of</dt>
            <dd className="font-mono">{item.parents.map(short).join(', ')}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Range</dt>
        <dd className="font-mono">
          {from ? short(from) + '..' + short(item.commit) : short(item.commit)}
          {base === item.commit && (
            <span className="font-sans text-muted-foreground">
              {' '}
              (comparison base)
            </span>
          )}
        </dd>
      </dl>
      {base !== item.commit && (
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => pick(item.commit)}
        >
          Set as comparison base
        </Button>
      )}
      <section aria-label="Changed files" className="grid gap-1">
        <h3 className="text-xs font-medium text-muted-foreground">
          Changed files
        </h3>
        {files.error ? (
          <p role="alert">{files.error.message}</p>
        ) : files.isPending ? (
          <p role="status">Reading files…</p>
        ) : (
          <>
            {!files.data.paths.length && (
              <p className="text-xs text-muted-foreground">No files changed</p>
            )}
            <ul className="grid max-h-64 overflow-auto">
              {files.data.paths.map((path) => (
                <li key={path}>
                  <DialogClose
                    className="flex min-h-6 w-full items-center gap-1 rounded-sm text-left hover:bg-hover focus-visible:outline-ring"
                    title={path}
                    aria-label={'Compare ' + path + ' at ' + short(item.commit)}
                    onClick={() =>
                      open(
                        tree,
                        path,
                        compare ? compare + '..' + item.commit : item.commit,
                      )
                    }
                  >
                    <FileDiff aria-hidden className="size-icon-sm shrink-0" />
                    <span className="truncate">{path}</span>
                  </DialogClose>
                </li>
              ))}
            </ul>
            {files.data.truncated && (
              <p role="status">
                Showing the first {files.data.paths.length} files
              </p>
            )}
          </>
        )}
      </section>
    </>
  )
}

export function LineHistory({
  source,
  tree,
  path,
  note,
  close,
  open,
}: Pick<Props, 'source' | 'tree' | 'open'> & {
  note: Attribution
  path: string
  close: () => void
}) {
  const [file, set] = useState(!note.commit)
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent className="max-h-[80vh] overflow-auto">
        <DialogTitle className="truncate pr-6">{path}</DialogTitle>
        <DialogDescription>
          {note.commit ? note.summary : 'Uncommitted line'} on {note.branch}
        </DialogDescription>
        {note.commit && (
          <>
            <p className="text-xs">
              Local branches containing this commit:{' '}
              {note.contains.join(', ') || 'none'}
            </p>
            <button
              type="button"
              className="w-fit text-ui hover:underline"
              onClick={() => set(!file)}
            >
              {file ? 'Show line history' : 'Show file revisions'}
            </button>
          </>
        )}
        <History
          key={String(file)}
          tree={tree}
          head={note.commit || 'HEAD'}
          source={source}
          note={file ? undefined : note}
          file={file ? path : undefined}
          open={(...args) => {
            close()
            open(...args)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
