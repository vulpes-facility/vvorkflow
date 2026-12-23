import { displayPath, childPath } from '../../model/display-path'
import { ChoiceButton } from '../command-palette/command-palette'
import { localKey } from '../../model/command-input'
import {
  CaseSensitive,
  ChevronRight,
  Regex,
  WholeWord,
  Search,
  ReplaceAll,
} from 'lucide-react'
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
import { cn, counted, errorText, useVirtualRows } from '@/shared/lib'
import {
  Button,
  Checkbox,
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
  eachPage,
  withPage,
  type SearchFile,
  type SearchMatch,
  type SearchOptions,
  type SearchResult,
} from '../../model/search'

const fieldClass =
  'min-h-8 max-h-24 min-w-0 flex-1 field-sizing-content resize-none rounded-md border border-input bg-editor py-1.5 pr-8 pl-2 text-ui text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive'

interface SearchViewProps {
  findInFolder?: { root: string; folder: string; at: number }
  onScopeApplied?: () => void
  replace?: ReplaceMatches
  dirty: (worktree: string, path: string) => boolean
  initial?: SearchOptions & { query: string; root?: string }
  /** The open worktrees, in the order of the Explorer. */
  worktrees: { path: string; name: string }[]
  /** Gives each page of the matches of a worktree as it comes. */
  search: (
    worktree: string,
    query: string,
    options: SearchOptions,
  ) => AsyncIterable<SearchResult>
  /**
   * Opens the file of a match, with the match selected: in preview on a
   * click or on Enter, and as a normal tab on a double-click.
   */
  onOpenMatch: (worktree: string, match: SearchMatch, preview: boolean) => void
}

/** One row of the tree of the results: a file, or a match in it. */
/**
 * A row of the result tree, with its place among the rows of its level
 * (`aria-posinset` of `aria-setsize`), because only the rows near the scroll
 * area render.
 */
type Row = { id: string; file: SearchFile; position: number; size: number } & (
  { kind: 'file' } | { kind: 'match'; match: SearchMatch }
)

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
  findInFolder,
  onScopeApplied,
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
  const field = useRef<HTMLTextAreaElement>(null)
  const filterCount = [
    root,
    options.folder,
    options.include,
    options.exclude,
    options.includeIgnored,
  ].filter(Boolean).length
  const [filters, setFilters] = useState(filterCount > 0)
  const [replacing, setReplacing] = useState(false)
  const replaceField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (replacing) replaceField.current?.focus()
  }, [replacing])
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
  const alert = useId()

  function reset() {
    run.current++
    setState('idle')
    setError(undefined)
    setReport(undefined)
    setFiles([])
  }

  // A request replaces the scope even when Search stays mounted. Invalidate
  // pending pages before selecting the query for the next search.
  const applyScope = useEffectEvent(() => {
    if (!findInFolder) return
    reset()
    setRoot(worktrees.length > 1 ? findInFolder.root : '')
    setOptions((previous) => ({ ...previous, folder: findInFolder.folder }))
    setFilters(true)
    field.current?.focus()
    field.current?.select()
    onScopeApplied?.()
  })
  useEffect(() => {
    if (findInFolder?.at === undefined) return
    // Wait for the Explorer menu to release the focus.
    let active = true
    queueMicrotask(() => {
      if (active) applyScope()
    })
    return () => {
      active = false
    }
  }, [findInFolder?.at])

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
        // Each page shows as it comes; a newer search leaves the pages of
        // this one, which stops it.
        await eachPage(search(worktree.path, text, next), (page) => {
          if (run.current !== current) return false
          setFiles((shown) => withPage(shown, worktree.path, page.matches))
          if (page.truncated) setTruncated(true)
          return true
        })
        if (run.current !== current) return
      } catch (thrown) {
        if (run.current !== current) return
        setError(errorText(thrown))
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
  // A folder request selects the saved query instead of running it.
  const [restoreQuery] = useState(!findInFolder)
  const restore = useEffectEvent(() => {
    if (restoreQuery && query) void start(query, options)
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

  const rows: Row[] = files.flatMap((file, place) => {
    const id = fileId(file)
    const row: Row = {
      kind: 'file',
      id,
      file,
      position: place + 1,
      size: files.length,
    }
    if (collapsed.has(id)) return [row]
    return [
      row,
      ...file.matches.map((match, index): Row => ({
        kind: 'match',
        id: `${id}\0${index}`,
        file,
        match,
        position: index + 1,
        size: file.matches.length,
      })),
    ]
  })
  const tabStop = rows.find((row) => row.id === active)?.id ?? rows[0]?.id
  // The engine stops at 2,000 matches; only the rows near the scroll area
  // render, and the tab stop of the tree always does.
  const {
    ref: list,
    items: shown,
    focus: focusRow,
  } = useVirtualRows({
    ids: rows.map((row) => row.id),
    kindOf: (index) => rows[index]!.kind,
    // The rows are at least as high as a target (WCAG 2.2 SC 2.5.8).
    fallback: 24,
    keep: rows.findIndex((row) => row.id === tabStop),
  })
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

  // A row that the keyboard moves to may not have rendered yet: it gets the
  // focus after the render that makes it the tab stop.
  const focus = (id: string | undefined) => {
    if (!id) return
    setActive(id)
    focusRow(id)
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
        else onOpenMatch(row.file.worktree, row.match, true)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    // The column can be narrower than a long preview, which then truncates.
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-2 px-3 py-2">
      <div className="grid min-w-0 gap-1">
        <div className="relative flex min-w-0">
          <textarea
            ref={field}
            role="searchbox"
            rows={Math.min(4, query.split('\n').length)}
            aria-label="Search text"
            placeholder="Search"
            title="Enter to search, Shift+Enter for a new line"
            value={query}
            onChange={(event) => {
              reset()
              setQuery(event.target.value)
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
            className={fieldClass}
          />
          <IconButton
            icon={Search}
            label="Search"
            keys="Enter"
            className="absolute top-1 right-1"
            disabled={!query || pending}
            onClick={() => {
              setReport(undefined)
              void start(query, options)
            }}
          />
        </div>
        {replacing && (
          <div className="grid min-w-0 gap-1">
            <div className="relative flex min-w-0">
              <textarea
                ref={replaceField}
                aria-label="Replace with"
                rows={Math.min(4, replacement.split('\n').length)}
                className={fieldClass}
                placeholder={
                  options.regex ? 'Replace with ($1, $2…)' : 'Replace with'
                }
                value={replacement}
                onChange={(event) => setReplacement(event.target.value)}
              />
              <IconButton
                icon={ReplaceAll}
                label="Replace All…"
                disabled={!canReplace}
                className="absolute top-1 right-1"
                onClick={() => setConfirm(true)}
              />
            </div>
            {truncated && (
              <p className="text-xs">
                Narrow your search before replacing all matches.
              </p>
            )}
          </div>
        )}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-y-1">
          <div className="flex items-center gap-0.5">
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
          <div className="flex items-center gap-0.5">
            {replace && (
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={replacing}
                onClick={() => setReplacing(!replacing)}
                className="gap-0.5 px-0.5 text-muted-foreground aria-expanded:text-foreground"
              >
                <ChevronRight
                  aria-hidden
                  className={cn('size-icon-sm', replacing && 'rotate-90')}
                />
                Replace
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={filters}
              onClick={() => setFilters(!filters)}
              className="gap-0.5 px-0.5 text-muted-foreground aria-expanded:text-foreground"
            >
              <ChevronRight
                aria-hidden
                className={cn('size-icon-sm', filters && 'rotate-90')}
              />
              Filters
              {filterCount > 0 && (
                <span className="ml-0.5 font-medium text-foreground tabular-nums">
                  {filterCount}
                </span>
              )}
            </Button>
          </div>
        </div>
      </div>
      {filters && (
        <div
          className="grid min-w-0 gap-1.5 text-xs"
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
            <ChoiceButton
              label="Search in"
              value={root}
              choose={(path) => {
                if (path === root) return
                reset()
                setRoot(path)
              }}
              options={[
                { id: '', name: 'All worktrees' },
                ...worktrees.map(({ path }) => ({
                  id: path,
                  name: displayPath(path),
                })),
              ]}
            />
          )}
          {(['folder', 'include', 'exclude'] as const).map((key) => (
            <label
              key={key}
              className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 text-muted-foreground"
            >
              <span className="w-12">
                {key === 'folder'
                  ? 'Folder'
                  : key === 'include'
                    ? 'Include'
                    : 'Exclude'}
              </span>
              <Input
                aria-label={key === 'folder' ? 'Folder' : 'Files to ' + key}
                className="h-7 bg-editor px-2"
                placeholder={
                  key === 'folder'
                    ? 'src'
                    : key === 'include'
                      ? '*.ts, *.tsx'
                      : 'dist, *.test.ts'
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
            <Checkbox
              checked={!!options.includeIgnored}
              onChange={() => toggle('includeIgnored')}
            />
            Include Git-ignored files
          </label>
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
        <p
          id={alert}
          role="alert"
          className="text-xs wrap-anywhere text-destructive"
        >
          {error}
        </p>
      )}
      <p
        role="status"
        className="border-t border-hairline pt-2 text-xs text-muted-foreground tabular-nums empty:hidden"
      >
        {state === 'searching'
          ? 'Searching…'
          : state === 'done'
            ? count === 0
              ? 'No results.'
              : `${counted(count, 'result')} in ${counted(files.length, 'file')}.${truncated ? ' The search stops at its limit.' : ''}`
            : ''}
      </p>
      {rows.length > 0 && (
        <ul
          ref={list}
          role="tree"
          aria-label="Results"
          onKeyDown={onKeyDown}
          className="-mx-3"
        >
          {shown.map((item) => {
            if (item.kind === 'space')
              return (
                <li
                  key={item.key}
                  role="none"
                  aria-hidden
                  style={{ height: item.height }}
                />
              )
            const row = rows[item.index]!
            const props = {
              'data-row-id': row.id,
              'aria-posinset': row.position,
              'aria-setsize': row.size,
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
              const worktree = several && !root ? nameOf(file.worktree) : ''
              return (
                <li
                  key={row.id}
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={open}
                  aria-selected={row.id === tabStop}
                  onClick={() => setOpen(file, !open)}
                  {...props}
                  className={cn(
                    props.className,
                    'mt-2 items-start pl-2 first:mt-0',
                  )}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      'mt-1 size-icon-sm shrink-0',
                      open && 'rotate-90',
                    )}
                  />
                  <span
                    className="min-w-0 flex-1 py-0.5"
                    title={displayPath(childPath(file.worktree, file.path))}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium">
                        {file.path.slice(slash + 1)}
                      </span>
                      <span className="shrink-0 rounded-md bg-selection px-1.5 text-xs text-foreground tabular-nums">
                        {file.matches.length}
                      </span>
                    </span>
                    {(worktree || folder) && (
                      <span className="flex justify-between gap-2 text-xs text-muted-foreground">
                        {worktree && (
                          <span
                            dir="rtl"
                            className={cn(
                              'truncate',
                              folder && 'max-w-1/2 shrink-0',
                            )}
                          >
                            <bdi>{worktree}</bdi>
                          </span>
                        )}
                        {folder && (
                          <span dir="rtl" className="min-w-0 truncate">
                            <bdi>{folder}</bdi>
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
            // Truncate the start of a long prefix. A nonbreaking space at its
            // end keeps the gap next to the match in the right-to-left box.
            const lead = preview.slice(0, start).trimStart()
            return (
              <li
                key={row.id}
                role="treeitem"
                aria-level={2}
                aria-selected={row.id === tabStop}
                onClick={() => onOpenMatch(row.file.worktree, match, true)}
                onDoubleClick={() =>
                  onOpenMatch(row.file.worktree, match, false)
                }
                {...props}
                className={cn(props.className, 'gap-2 pl-3')}
              >
                <span className="min-w-6 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
                  <span className="sr-only">Line </span>
                  {match.line}
                </span>
                <span
                  title={preview}
                  className="flex min-w-0 flex-1 items-baseline overflow-hidden font-mono text-xs whitespace-pre"
                >
                  {lead && (
                    <span
                      dir="rtl"
                      className="max-w-1/3 shrink-0 overflow-hidden text-ellipsis"
                    >
                      <bdi>{lead.replace(/ $/, '\u00a0')}</bdi>
                    </span>
                  )}
                  <mark className="min-w-0 overflow-hidden rounded-xs bg-editor-match font-semibold text-ellipsis text-foreground">
                    {preview.slice(start, start + length)}
                  </mark>
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">
                    {preview.slice(start + length)}
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
