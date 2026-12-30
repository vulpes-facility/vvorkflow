import { displayPath, childPath } from '../../model/display-path'
import { ChoiceButton } from '../command-palette/command-palette'
import { localKey } from '../../model/command-input'
import {
  clickOpen,
  isMenuKey,
  openRowMenu,
  type RowOpen,
} from '../../model/row-open'
import { PathMenuItems } from '../path-menu-items'
import {
  CaseSensitive,
  ChevronRight,
  Regex,
  Replace,
  WholeWord,
  Search,
  ReplaceAll,
} from 'lucide-react'
import { useSearchWatches } from '../../model/changes'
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
import { FileTypeIcon } from '@/shared/file-icon'
import {
  cn,
  counted,
  errorText,
  relativeName,
  relativeParent,
  useVirtualRows,
} from '@/shared/lib'
import {
  Button,
  Checkbox,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  IconButton,
  Input,
} from '@/shared/ui'
import {
  eachPage,
  MatchPreview,
  searchStatus,
  withPage,
  type SearchFile,
  type SearchMatch,
  type SearchOptions,
  type SearchResult,
} from '@/shared/search'
import {
  replaceResults,
  type ReplaceMatches,
  nextAfterReplace,
  seedQuery,
  withFileMatches,
} from '../../model/search'

const fieldClass =
  'min-h-8 max-h-24 min-w-0 flex-1 field-sizing-content resize-none rounded-md border border-input bg-editor py-1.5 pr-8 pl-2 text-ui text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive'

/**
 * A request of a command to the Search view: show it with the selection of
 * the editor as the query, with Replace open, or with no results.
 */
export interface SearchRequest {
  at: number
  /** The selection of the editor of the active tab. */
  selection?: string
  replace?: boolean
  clear?: boolean
}

interface SearchViewProps {
  findInFolder?: { root: string; folder: string; at: number }
  onScopeApplied?: () => void
  request?: SearchRequest
  onRequestApplied?: () => void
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
   * Opens the file of a row, with the match of a match row selected, in the
   * way of a row of a side bar view (`RowOpen`).
   */
  onOpen: (
    worktree: string,
    path: string,
    open: RowOpen,
    match?: SearchMatch,
  ) => void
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
  onOpen,
  findInFolder,
  onScopeApplied,
  request,
  onRequestApplied,
  initial,
}: SearchViewProps) {
  const journal = useContext(JournalContext)
  // A saved scope may have left the visible list. Keep the query, but
  // never silently replay it against every remaining checkout.
  const [paused, setPaused] = useState(
    () =>
      !!initial?.root && !worktrees.some((tree) => tree.path === initial.root),
  )
  const [query, setQuery] = useState(initial?.query ?? '')
  const [options, setOptions] = useState<SearchOptions>({
    matchCase: initial?.matchCase ?? false,
    wholeWord: initial?.wholeWord ?? false,
    regex: initial?.regex ?? false,
    include: initial?.include ?? '',
    exclude: initial?.exclude ?? '',
    folder: paused ? '' : (initial?.folder ?? ''),
    includeIgnored: initial?.includeIgnored ?? false,
  })
  const [root, setRoot] = useState(paused ? '' : (initial?.root ?? ''))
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
  // The field that gets the focus after the render that shows it: each ask
  // is a new object.
  const [focusAsk, setFocusAsk] = useState<{ field: 'query' | 'replace' }>()
  const setFocusField = (name: 'query' | 'replace') =>
    setFocusAsk({ field: name })
  useEffect(() => {
    if (!focusAsk) return
    const target = focusAsk.field === 'replace' ? replaceField : field
    target.current?.focus()
    target.current?.select()
  }, [focusAsk])
  const [replacement, setReplacement] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [report, setReport] =
    useState<Awaited<ReturnType<typeof replaceResults>>>()
  const [files, setFiles] = useState<SearchFile[]>([])
  const [phase, setPhase] = useState<'idle' | 'first' | 'searching' | 'done'>(
    'idle',
  )
  const state = phase === 'first' ? 'searching' : phase
  useSearchWatches(
    state === 'idle'
      ? []
      : worktrees
          .filter((tree) => !root || tree.path === root)
          .map((tree) => tree.path),
    phase === 'first',
  )
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string>()
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [active, setActive] = useState<string>()
  const run = useRef(0)
  const alert = useId()

  function reset() {
    run.current++
    setPhase('idle')
    setError(undefined)
    setReport(undefined)
    setFiles([])
  }

  // A request replaces the scope even when Search stays mounted. Invalidate
  // pending pages before selecting the query for the next search.
  const applyScope = useEffectEvent(() => {
    if (!findInFolder) return
    reset()
    setPaused(false)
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
    setPaused(false)
    const current = ++run.current
    setFiles([])
    setTruncated(false)
    setError(undefined)
    setCollapsed(new Set())
    setActive(undefined)
    if (!text) {
      setPhase('idle')
      return
    }
    // Keep the watches of a previous answer when the text changes.
    setPhase((previous) =>
      previous === 'idle' || previous === 'first' ? 'first' : 'searching',
    )
    if (root && !worktrees.some((tree) => tree.path === root)) {
      setError('This worktree is unavailable. Select a different search scope.')
      setPhase('idle')
      return
    }
    for (const worktree of worktrees) {
      if (root && root !== worktree.path) continue
      try {
        // Each page shows as it comes; a newer search leaves the pages of
        // this one, which stops it.
        await eachPage(search(worktree.path, text, next), (page) => {
          if (run.current !== current) return false
          setPhase('searching')
          setFiles((shown) => withPage(shown, worktree.path, page.matches))
          if (page.truncated) setTruncated(true)
          return true
        })
        if (run.current !== current) return
      } catch (thrown) {
        if (run.current !== current) return
        setError(errorText(thrown))
        setPhase('idle')
        return
      }
    }
    if (run.current === current) setPhase('done')
  }

  useEffect(() => {
    if (journal) {
      journal.searched({
        query,
        ...options,
        root: paused ? initial?.root : root,
      })
    }
  }, [journal, query, options, root, paused, initial?.root])
  // A command shows the view with the selection of the editor as the query,
  // which runs at once, or with no results; the filters stay.
  const applyRequest = useEffectEvent(() => {
    if (!request) return
    onRequestApplied?.()
    if (request.clear) {
      reset()
      setQuery('')
      setTruncated(false)
      setCollapsed(new Set())
      setActive(undefined)
      setFocusField('query')
      return
    }
    if (request.replace && replace) setReplacing(true)
    const seed = seedQuery(request.selection ?? '', options.regex)
    if (seed !== undefined) {
      setReport(undefined)
      setQuery(seed)
      void start(seed, options)
    }
    setFocusField(
      request.replace && replace && (seed ?? query) ? 'replace' : 'query',
    )
  })
  useEffect(() => {
    if (request?.at === undefined) return
    // Wait for the menu or the palette to release the focus.
    let active = true
    queueMicrotask(() => {
      if (active) applyRequest()
    })
    return () => {
      active = false
    }
  }, [request?.at])

  // A folder or a command request takes the place of the saved query.
  const [restoreQuery] = useState(!findInFolder && !request)
  const restore = useEffectEvent(() => {
    if (restoreQuery && !paused && query) void start(query, options)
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
  // Replaces one match, with no confirmation, and keeps the focus on the
  // match or the file after it (docs/architecture/tools.md, "Search").
  async function replaceOne(file: SearchFile, index: number) {
    // While pages still come, the files of this render are not the last ones.
    if (!replace || pending || state === 'searching') return
    const { worktree, path, matches } = file
    if (dirty(worktree, path)) {
      setReport({
        changed: 0,
        errors: [{ worktree, path, message: 'Unsaved edits.' }],
      })
      return
    }
    const token = run.current
    setPending(true)
    // The answer of a stale search changes nothing.
    const settle = (result: Awaited<ReturnType<typeof replaceResults>>) => {
      if (run.current !== token) return false
      setPending(false)
      setReport(result)
      return true
    }
    let answer
    try {
      answer = await replace({
        search: { ...options, query, worktree },
        path,
        replacement,
        count: matches.length,
        expected: matches[0]!.version,
        index,
      })
    } catch (thrown) {
      settle({
        changed: 0,
        errors: [{ worktree, path, message: errorText(thrown) }],
      })
      return
    }
    if (!settle({ changed: 1, errors: [] })) return
    const next = withFileMatches(files, worktree, path, answer.matches)
    setFiles(next)
    const after = nextAfterReplace(next, files.indexOf(file), file, index)
    if (!after) setFocusField('query')
    else if (after.match === undefined) focus(fileId(after.file))
    else focus(`${fileId(after.file)}\0${after.match}`)
  }
  const several = worktrees.length > 1
  const open = (row: Row, way: RowOpen) =>
    onOpen(
      row.file.worktree,
      row.file.path,
      way,
      row.kind === 'match' ? row.match : undefined,
    )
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
  // The row of the open menu, which gets the focus back when it closes.
  const [menu, setMenu] = useState<{ row: Row; element: HTMLElement }>()
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    // The Replace button of a row keeps its keys.
    if (
      !localKey(event.nativeEvent, event.key === 'F10') ||
      (event.target as Element).closest('button')
    )
      return
    const index = rows.findIndex((row) => row.id === tabStop)
    const row = rows[index]
    if (!row) return
    if (isMenuKey(event)) {
      const item = (event.target as Element).closest('[data-row-id]')
      if (item) openRowMenu(item)
      event.preventDefault()
      return
    }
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
        else open(row, 'preview')
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    // The column can be narrower than a long preview, which then truncates.
    <div
      data-search-view
      className="grid grid-cols-[minmax(0,1fr)] content-start gap-2 px-3 py-2"
    >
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
                onClick={() => {
                  setReplacing(!replacing)
                  if (!replacing) setFocusField('replace')
                }}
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
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Enter in a field of the filters bubbles here.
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
                setPaused(false)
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
            <span>Replaced {counted(report.changed, 'match', 'matches')}.</span>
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
        {searchStatus(state, files, truncated)}
      </p>
      {rows.length > 0 && (
        <ContextMenu>
          <ContextMenuTrigger
            className="-mx-3"
            // The menu is about the row under the pointer, or the row with
            // the focus for the keys.
            onContextMenuCapture={(event) => {
              const element = (event.target as Element).closest<HTMLElement>(
                '[data-row-id]',
              )
              const row = rows.find(
                (each) => each.id === element?.dataset.rowId,
              )
              if (!element || !row) {
                event.stopPropagation()
                event.preventDefault()
                return
              }
              element.focus()
              setMenu({ row, element })
            }}
          >
            <ul
              ref={list}
              role="tree"
              aria-label="Results"
              onKeyDown={onKeyDown}
            >
              {shown.map((item) => {
                if (item.kind === 'space')
                  return (
                    <li
                      key={item.key}
                      role="none"
                      // oxlint-disable-next-line jsx-a11y/role-supports-aria-props -- The spacer of the virtual list stays out of the accessibility tree.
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
                  const folder = relativeParent(file.path)
                  const name = relativeName(file.path)
                  const worktree = several && !root ? nameOf(file.worktree) : ''
                  return (
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- The tree takes the keys of its rows.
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
                      <FileTypeIcon name={name} className="mt-1 size-icon-sm" />
                      <span
                        className="min-w-0 flex-1 py-0.5"
                        title={displayPath(childPath(file.worktree, file.path))}
                      >
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-medium">{name}</span>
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
                const index = row.position - 1
                return (
                  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- The tree takes the keys of its rows.
                  <li
                    key={row.id}
                    role="treeitem"
                    aria-level={2}
                    aria-selected={row.id === tabStop}
                    onClick={(event) => {
                      const way = clickOpen(event)
                      if (way) open(row, way)
                    }}
                    onDoubleClick={(event) => {
                      if (!event.altKey) open(row, 'keep')
                    }}
                    {...props}
                    className={cn(props.className, 'gap-2 pl-3')}
                  >
                    <span className="min-w-6 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
                      <span className="sr-only">Line </span>
                      {match.line}
                    </span>
                    <MatchPreview match={match} className="text-xs" />
                    {replacing && replace && (
                      // The button of the tab stop is the next tab stop.
                      <IconButton
                        icon={Replace}
                        label="Replace"
                        className="shrink-0"
                        tabIndex={row.id === tabStop ? 0 : -1}
                        disabled={pending || state === 'searching'}
                        onClick={(event) => {
                          event.stopPropagation()
                          void replaceOne(row.file, index)
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          </ContextMenuTrigger>
          <ContextMenuContent
            finalFocus={() => (menu?.element.isConnected ? menu.element : null)}
          >
            {menu && (
              <>
                <ContextMenuItem onClick={() => open(menu.row, 'keep')}>
                  Open
                </ContextMenuItem>
                <ContextMenuItem onClick={() => open(menu.row, 'side')}>
                  Open to the side
                </ContextMenuItem>
                <ContextMenuSeparator />
                <PathMenuItems
                  worktree={menu.row.file.worktree}
                  path={menu.row.file.path}
                />
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
      )}
    </div>
  )
}
