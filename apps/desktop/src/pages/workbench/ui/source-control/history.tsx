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
  open: (tree: string, path: string, comparison: string) => void
}

export function History({ source, tree, head, open }: Props) {
  const [expanded, expand] = useState(true)
  const [selected, select] = useState('')
  const history = useQuery({
    queryKey: ['git-history', tree, head],
    enabled: expanded && !!head,
    retry: false,
    staleTime: Infinity,
    queryFn: () => source.history(tree),
  })
  const commit = history.data?.find((item) => item.commit === selected)
  const files = useQuery({
    queryKey: ['commit-files', tree, selected],
    enabled: expanded && !!commit,
    retry: false,
    staleTime: Infinity,
    queryFn: () => source.commitFiles(tree, selected),
  })
  const Arrow = expanded ? ChevronDown : ChevronRight
  return (
    <section className="min-w-0 border-t border-hairline pt-1">
      <h3>
        <button
          className="flex min-h-7 w-full items-center gap-1 font-semibold focus-visible:outline-ring"
          type="button"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <Arrow aria-hidden className="size-icon-sm" /> Recent Commits
        </button>
      </h3>
      {expanded &&
        (!head ? (
          <p className="py-2 text-xs text-muted-foreground">No commits yet</p>
        ) : history.error ? (
          <p role="alert">{history.error.message}</p>
        ) : history.isPending ? (
          <p role="status">Reading history…</p>
        ) : (
          history.data.map((item) => {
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
                  <GitCommitHorizontal
                    aria-hidden
                    className="mt-0.5 size-icon-sm shrink-0 text-subtle-foreground"
                  />
                  <span className="min-w-0 flex-1">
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
                            onClick={() => open(tree, path, item.commit)}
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
