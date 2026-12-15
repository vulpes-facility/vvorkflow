import { lanes } from '../../model/graph'
import { Graph } from './graph'
import type { Attribution } from '@/shared/api'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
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

interface Props {
  source: GitSource
  tree: string
  head: string
  note?: Attribution
  file?: string
  open: (tree: string, path: string, comparison: string) => void
}

export function History({ source, tree, head, open, note, file }: Props) {
  const [expanded, expand] = useState(true)
  const [selected, select] = useState(note?.commit ?? '')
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
  const compare = base && base !== selected ? base : undefined
  const commit = history.data?.find((item) => item.commit === selected)
  const files = useQuery({
    queryKey: ['commit-files', tree, selected, compare],
    enabled: expanded && !!commit,
    retry: false,
    staleTime: Infinity,
    queryFn: () => source.commitFiles(tree, selected, compare),
  })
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
              select('')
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
          history.data.map((item, i) => {
            const active = commit === item
            const when = new Date(item.time * 1000).toLocaleString(undefined, {
              dateStyle: 'short',
              timeStyle: 'short',
            })
            return (
              <div key={item.commit}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2 rounded-sm px-1 py-1 text-left hover:bg-hover focus-visible:outline-ring aria-expanded:bg-hover"
                  title={[item.summary, item.author, when, item.commit].join(
                    '\n',
                  )}
                  aria-expanded={active}
                  onClick={() => select(active ? '' : item.commit)}
                >
                  {graph ? (
                    <Graph row={rows[i]!} />
                  ) : (
                    <GitCommitHorizontal
                      aria-hidden
                      className="mt-0.5 size-icon-sm shrink-0 text-subtle-foreground"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    {graph && item.refs && (
                      <span
                        className="block truncate text-xs text-git-added"
                        title={item.refs}
                      >
                        {item.refs}
                      </span>
                    )}
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate">
                        {item.summary || '(no message)'}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {item.commit.slice(0, 8)}
                      </span>
                    </span>
                    <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                      <span className="truncate">{item.author}</span>
                      <time className="shrink-0 tabular-nums">{when}</time>
                    </span>
                  </span>
                </button>
                {active && (
                  <div className="ml-3 border-l border-hairline pl-3">
                    <div className="grid gap-1 py-1 text-xs">
                      <p className="break-all select-text">{item.summary}</p>
                      <p className="font-mono break-all text-muted-foreground select-text">
                        {item.commit}
                      </p>
                      {item.parents.length > 1 && (
                        <p>
                          Merge of{' '}
                          {item.parents.map((p) => p.slice(0, 8)).join(', ')}
                        </p>
                      )}
                      {compare && (
                        <p>
                          {compare.slice(0, 8)} → {selected.slice(0, 8)}
                        </p>
                      )}
                      {base !== selected && (
                        <button
                          type="button"
                          className="min-h-6 w-fit hover:underline focus-visible:outline-ring"
                          onClick={() => pick(selected)}
                        >
                          Set as comparison base
                        </button>
                      )}
                    </div>
                    {files.error ? (
                      <p role="alert">{files.error.message}</p>
                    ) : files.isPending ? (
                      <p role="status">Reading files…</p>
                    ) : (
                      <>
                        {!files.data.paths.length && (
                          <p className="py-1 text-xs text-muted-foreground">
                            No files changed
                          </p>
                        )}
                        {files.data.paths.map((path) => (
                          <button
                            className="flex min-h-6 w-full items-center gap-1 rounded-sm text-left hover:bg-hover focus-visible:outline-ring"
                            type="button"
                            key={path}
                            title={path}
                            aria-label={
                              'Compare ' +
                              path +
                              ' at ' +
                              item.commit.slice(0, 8)
                            }
                            onClick={() =>
                              open(
                                tree,
                                path,
                                compare
                                  ? compare + '..' + item.commit
                                  : item.commit,
                              )
                            }
                          >
                            <FileDiff
                              aria-hidden
                              className="size-icon-sm shrink-0"
                            />
                            <span className="truncate">{path}</span>
                          </button>
                        ))}
                        {files.data.truncated && (
                          <p role="status">
                            Showing the first {files.data.paths.length} files
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })
        ))}
    </section>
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
