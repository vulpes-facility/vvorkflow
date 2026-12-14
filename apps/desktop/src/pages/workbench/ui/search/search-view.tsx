import { localKey } from '../../model/command-input'
import { CaseSensitive, ChevronRight, Regex, WholeWord } from 'lucide-react'
import { JournalContext } from '../../model/workspace-journal'
import {
  useEffect,
  useEffectEvent,
  useContext,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { cn } from '@/shared/lib'
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  IconButton,
  Input,
} from '@/shared/ui'
import {
  replaceResults,
  type ReplaceMatches,
  filesOf,
  type SearchFile,
  type SearchMatch,
  type SearchOptions,
  type SearchResult,
} from '../../model/search'

interface SearchViewProps {
  replace?: ReplaceMatches
  dirty: (worktree: string, path: string) => boolean
  initial?: SearchOptions & { query: string; root?: string }
  /** The open worktrees, in the order of the Explorer. */
  worktrees: { path: string; name: string }[]
  search: (
    worktree: string,
    query: string,
    options: SearchOptions,
  ) => Promise<SearchResult>
  /** Opens the file of a match, with the match selected. */
  onOpenMatch: (worktree: string, match: SearchMatch) => void
}

/** One row of the tree of the results: a file, or a match in it. */
type Row =
  | { kind: 'file'; id: string; file: SearchFile }
  | { kind: 'match'; id: string; file: SearchFile; match: SearchMatch }

const fileId = (file: SearchFile) => `${file.worktree}\0${file.path}`

/**
 * The Search view (`docs/architecture.md`, "Tools", "Search"): the query
 * with its options, and the matches of each open worktree in a tree, by
 * file. Enter searches; a new search makes the answers of the last one
 * stale.
 */
export function SearchView({
  worktrees,
  search,
  replace,
  dirty,
  onOpenMatch,
  initial,
}: SearchViewProps) {
  const journal = useContext(JournalContext)
  const [query, setQuery] = useState(initial?.query ?? '')
  const [options, setOptions] = useState<SearchOptions>({
    matchCase: initial?.matchCase ?? false,
    wholeWord: initial?.wholeWord ?? false,
    regex: initial?.regex ?? false,
    include: initial?.include ?? '',
    exclude: initial?.exclude ?? '',
    folder: initial?.folder ?? '',
    includeIgnored: initial?.includeIgnored ?? false,
  })
  const [root, setRoot] = useState(initial?.root ?? '')
  const [filters, setFilters] = useState(
    Boolean(
      root ||
      options.include ||
      options.exclude ||
      options.folder ||
      options.includeIgnored,
    ),
  )
  const [replacing, setReplacing] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [report, setReport] =
    useState<Awaited<ReturnType<typeof replaceResults>>>()
  const [files, setFiles] = useState<SearchFile[]>([])
  const [state, setState] = useState<'idle' | 'searching' | 'done'>('idle')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string>()
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [active, setActive] = useState<string>()
  const run = useRef(0)
  const items = useRef(new Map<string, HTMLElement>())
  const alert = useId()

  function reset() {
    run.current++
    setState('idle')
    setError(undefined)
    setReport(undefined)
    setFiles([])
  }

  async function start(text: string, next: SearchOptions) {
    const current = ++run.current
    setFiles([])
    setTruncated(false)
    setError(undefined)
    setCollapsed(new Set())
    setActive(undefined)
    if (!text) {
      setState('idle')
      return
    }
    setState('searching')
    if (root && !worktrees.some((tree) => tree.path === root)) {
      setError('This worktree is unavailable. Select a different search scope.')
      setState('idle')
      return
    }
    for (const worktree of worktrees) {
      if (root && root !== worktree.path) continue
      try {
        const result = await search(worktree.path, text, next)
        if (run.current !== current) return
        setFiles((shown) => [...shown, ...filesOf(worktree.path, result)])
        if (result.truncated) setTruncated(true)
      } catch (thrown) {
        if (run.current !== current) return
        setError(thrown instanceof Error ? thrown.message : String(thrown))
        setState('idle')
        return
      }
    }
    if (run.current === current) setState('done')
  }

  useEffect(() => {
    if (journal) {
      journal.searched({ query, ...options, root })
    }
  }, [journal, query, options, root])
  // A saved query is local to this workspace. Always read fresh results.
  const restore = useEffectEvent(() => {
    if (query) void start(query, options)
  })
  useEffect(() => {
    const generation = run
    let active = true
    queueMicrotask(() => {
      if (active) restore()
    })
    return () => {
      active = false
      generation.current++
    }
  }, [])
  const toggle = (
    key: 'regex' | 'matchCase' | 'wholeWord' | 'includeIgnored',
  ) => {
    setReport(undefined)
    const next = { ...options, [key]: !options[key] }
    setOptions(next)
    if (query) void start(query, next)
  }

  const rows: Row[] = files.flatMap((file) => {
    const id = fileId(file)
    const row: Row = { kind: 'file', id, file }
    if (collapsed.has(id)) return [row]
    return [
      row,
      ...file.matches.map((match, index): Row => ({
        kind: 'match',
        id: `${id}\0${index}`,
        file,
        match,
      })),
    ]
  })
  const tabStop = rows.find((row) => row.id === active)?.id ?? rows[0]?.id
  const count = files.reduce((sum, file) => sum + file.matches.length, 0)
  const canReplace =
    !!replace && state === 'done' && count > 0 && !truncated && !pending
  async function apply() {
    if (!canReplace || !replace || !confirm) return
    const token = run.current
    setPending(true)
    const result = await replaceResults(
      files,
      { ...options, query },
      replacement,
      replace,
      dirty,
      () => token === run.current,
    )
    if (run.current !== token) return
    setPending(false)
    setConfirm(false)
    setReport(result)
    void start(query, options)
  }
  const several = worktrees.length > 1
  const nameOf = (path: string) =>
    worktrees.find((worktree) => worktree.path === path)?.name ?? path

  const focus = (id: string | undefined) => {
    if (!id) return
    setActive(id)
    items.current.get(id)?.focus()
  }
  const setOpen = (file: SearchFile, open: boolean) => {
    const id = fileId(file)
    const next = new Set(collapsed)
    if (open) next.delete(id)
    else next.add(id)
    setCollapsed(next)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (!localKey(event.nativeEvent)) return
    const index = rows.findIndex((row) => row.id === tabStop)
    const row = rows[index]
    if (!row) return
    const fileOpen = !collapsed.has(fileId(row.file))
    switch (event.key) {
      case 'ArrowDown':
        focus(rows[index + 1]?.id)
        break
      case 'ArrowUp':
        focus(rows[index - 1]?.id)
        break
      case 'Home':
        focus(rows[0]?.id)
        break
      case 'End':
        focus(rows.at(-1)?.id)
        break
      case 'ArrowRight':
        if (row.kind === 'file' && !fileOpen) setOpen(row.file, true)
        else if (row.kind === 'file') focus(rows[index + 1]?.id)
        break
      case 'ArrowLeft':
        if (row.kind === 'file') setOpen(row.file, false)
        else focus(fileId(row.file))
        break
      case 'Enter':
        if (row.kind === 'file') setOpen(row.file, !fileOpen)
        else onOpenMatch(row.file.worktree, row.match)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    // The column can be narrower than a long preview, which then truncates.
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-2 px-3 py-2">
      <div className="flex items-center gap-0.5">
        <textarea
          role="searchbox"
          rows={Math.min(4, query.split('\n').length)}
          aria-label="Search text"
          placeholder="Search"
          value={query}
          onChange={(event) => {
            reset()
            setQuery(event.target.value)
            setError(undefined)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !localKey(event.nativeEvent)) return
            event.preventDefault()
            void start(query, options)
          }}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? alert : undefined}
          className="min-h-8 min-w-0 flex-1 resize-y rounded-md border border-input bg-editor px-2 py-1 text-ui focus-visible:outline-ring"
        />
        <IconButton
          icon={CaseSensitive}
          label="Match case"
          pressed={options.matchCase}
          onClick={() => toggle('matchCase')}
        />
        <IconButton
          icon={WholeWord}
          label="Match whole word"
          pressed={options.wholeWord}
          onClick={() => toggle('wholeWord')}
        />
        <IconButton
          icon={Regex}
          label="Use regular expression"
          pressed={options.regex}
          onClick={() => toggle('regex')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={filters}
          onClick={() => setFilters(!filters)}
        >
          Filters
        </Button>
        {replace && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={replacing}
            onClick={() => setReplacing(!replacing)}
          >
            Replace
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={!query || pending}
          onClick={() => {
            setReport(undefined)
            void start(query, options)
          }}
        >
          Search
        </Button>
      </div>
      {filters && (
        <div
          className="grid min-w-0 gap-2 text-xs"
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              event.target instanceof HTMLInputElement &&
              event.target.type !== 'checkbox' &&
              localKey(event.nativeEvent)
            ) {
              event.preventDefault()
              setReport(undefined)
              void start(query, options)
            }
          }}
        >
          {(several || root) && (
            <select
              className="h-8 min-w-0 rounded-md border border-input bg-editor px-1"
              aria-label="Search in"
              value={root}
              onChange={(event) => {
                reset()
                setRoot(event.target.value)
              }}
            >
              <option value="">All worktrees</option>
              {worktrees.map((tree) => (
                <option key={tree.path} value={tree.path}>
                  {tree.path}
                </option>
              ))}
            </select>
          )}
          {(['folder', 'include', 'exclude'] as const).map((key) => (
            <label key={key} className="grid min-w-0 gap-1">
              {key === 'folder'
                ? 'Folder'
                : key === 'include'
                  ? 'Files to include'
                  : 'Files to exclude'}
              <Input
                placeholder={
                  key === 'folder'
                    ? 'src'
                    : key === 'include'
                      ? '**/*.{ts,tsx}'
                      : 'dist, **/*.test.ts'
                }
                value={options[key] ?? ''}
                onChange={(event) => {
                  reset()
                  setOptions({ ...options, [key]: event.target.value })
                }}
              />
            </label>
          ))}
          <label className="flex min-h-6 items-center gap-2">
            <input
              className="size-6"
              type="checkbox"
              checked={!!options.includeIgnored}
              onChange={() => toggle('includeIgnored')}
            />
            Include Git-ignored files
          </label>
          <p className="text-muted-foreground">
            Separate patterns with commas. Shift+Enter adds a line in the search
            box.
          </p>
        </div>
      )}
      {replacing && (
        <div className="grid min-w-0 gap-1">
          <textarea
            aria-label="Replace with"
            rows={1}
            className="min-h-8 resize-y rounded-md border border-input bg-editor px-2 py-1 text-ui focus-visible:outline-ring"
            placeholder={
              options.regex ? 'Replace with ($1, $2…)' : 'Replace with'
            }
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!canReplace}
            onClick={() => setConfirm(true)}
          >
            Replace All…
          </Button>
          {truncated && (
            <p className="text-xs">
              Narrow your search before replacing all matches.
            </p>
          )}
        </div>
      )}
      <Dialog
        open={confirm}
        onOpenChange={(value) => {
          if (!pending) setConfirm(value)
        }}
      >
        <DialogContent>
          <DialogTitle>
            Replace {count} matches in {files.length} files?
          </DialogTitle>
          <DialogDescription>
            This writes directly to disk. Files with unsaved edits or newer
            versions will be skipped.
          </DialogDescription>
          <pre className="max-h-40 overflow-auto text-ui whitespace-pre-wrap">
            {query} → {replacement || '(delete)'}
          </pre>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </Button>
            <Button disabled={!canReplace} onClick={() => void apply()}>
              {pending ? 'Replacing…' : 'Replace All'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {report && (
        <div role="status" className="grid min-w-0 gap-2 text-xs wrap-anywhere">
          <div className="flex flex-wrap gap-x-3 tabular-nums">
            <span>Replaced {report.changed} matches.</span>
            {report.errors.length > 0 && (
              <span>Skipped {report.errors.length}.</span>
            )}
          </div>
          {report.errors.slice(0, 3).map(({ worktree, path, message }) => (
            <div key={worktree + '\0' + path} className="grid gap-0.5">
              {several && (
                <span className="text-muted-foreground">
                  {nameOf(worktree)}
                </span>
              )}
              <span className="font-medium">{path}</span>
              <span className="text-muted-foreground">{message}</span>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p id={alert} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {state === 'searching'
          ? 'Searching…'
          : state === 'done'
            ? count === 0
              ? 'No results.'
              : `${count} ${count === 1 ? 'result' : 'results'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}.${truncated ? ' The search stops at its limit.' : ''}`
            : ''}
      </p>
      {rows.length > 0 && (
        <ul
          role="tree"
          aria-label="Results"
          onKeyDown={onKeyDown}
          className="-mx-3"
        >
          {rows.map((row) => {
            const props = {
              tabIndex: row.id === tabStop ? 0 : -1,
              onFocus: () => setActive(row.id),
              className:
                'flex min-h-6 cursor-default items-center gap-1 pr-3 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
            }
            if (row.kind === 'file') {
              const { file } = row
              const open = !collapsed.has(row.id)
              const slash = file.path.lastIndexOf('/')
              const folder = slash < 0 ? '' : file.path.slice(0, slash)
              return (
                <li
                  key={row.id}
                  role="treeitem"
                  ref={(element) => {
                    if (element) items.current.set(row.id, element)
                    else items.current.delete(row.id)
                  }}
                  aria-level={1}
                  aria-expanded={open}
                  aria-selected={row.id === tabStop}
                  onClick={() => setOpen(file, !open)}
                  {...props}
                  className={cn(props.className, 'pl-2')}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn('size-icon-sm shrink-0', open && 'rotate-90')}
                  />
                  <span className="min-w-0 flex-1 py-0.5" title={file.path}>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium">
                        {file.path.slice(slash + 1)}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {file.matches.length}
                      </span>
                    </span>
                    {(folder || several) && (
                      <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                        {folder && <span className="truncate">{folder}</span>}
                        {several && (
                          <span
                            title={file.worktree}
                            className="ml-auto max-w-1/2 truncate"
                          >
                            {nameOf(file.worktree)}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </li>
              )
            }
            const { match } = row
            const { preview, start, length } = match
            // A short part before the match, so that the match shows in a
            // narrow side bar.
            const before = Array.from(preview.slice(0, start).trimStart())
            const lead =
              before.length > 30
                ? `…${before.slice(-30).join('')}`
                : before.join('')
            return (
              <li
                key={row.id}
                role="treeitem"
                ref={(element) => {
                  if (element) items.current.set(row.id, element)
                  else items.current.delete(row.id)
                }}
                aria-level={2}
                aria-selected={row.id === tabStop}
                onClick={() => onOpenMatch(row.file.worktree, match)}
                {...props}
                className={cn(props.className, 'pl-8')}
              >
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  <span className="sr-only">Line </span>
                  {match.line}
                </span>
                <span className="min-w-0 truncate whitespace-pre">
                  {lead}
                  <mark className="rounded-xs bg-editor-match font-semibold text-foreground">
                    {preview.slice(start, start + length)}
                  </mark>
                  {preview.slice(start + length)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
