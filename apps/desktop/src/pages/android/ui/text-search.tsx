import { useQuery } from '@tanstack/react-query'
import { CaseSensitive, Regex, WholeWord, X } from 'lucide-react'
import { useState } from 'react'
import {
  childPath,
  cn,
  displayPath,
  localKey,
  useVirtualRows,
} from '@/shared/lib'
import {
  MatchPreview,
  searchStatus,
  type SearchFile,
  type SearchMatch,
} from '@/shared/search'
import { Button, Input } from '@/shared/ui'
import { textSearch, type SearchFlags } from '../api/search'
import type { Checkout } from '../api/workspace'
import { Failure, IconAction, TopBar, WorktreeSelect } from './controls'
import type { Place } from './file-editor'

type Row =
  | { kind: 'file'; id: string; file: SearchFile }
  | { kind: 'match'; id: string; file: SearchFile; match: SearchMatch }

/**
 * The text search of a workspace on a phone (docs/architecture/android.md,
 * "Workspaces and files"): the matches of the files of its worktrees, as the
 * Search view of the desktop finds them, read-only. The input, the toggles
 * and the state keep their places, and the matches show in the list.
 */
export function TextSearch({
  source,
  title,
  trees,
  offline,
  hidden,
  open,
  back,
}: {
  /** The PC, so that two PCs never share a result. */
  source: string
  title: string
  trees: Checkout[]
  offline: boolean
  /** The view stays, with its matches, while a file of a match is open. */
  hidden: boolean
  open: (worktree: string, path: string, place: Place) => void
  back: () => void
}) {
  const [text, setText] = useState('')
  // A search of a large workspace takes the PC seconds, so it starts on
  // Enter, as on the desktop, and each Enter searches again. The count
  // tells one Enter from the next.
  const [run, setRun] = useState({ query: '', count: 0 })
  const { query } = run
  const [flags, setFlags] = useState<SearchFlags>({
    matchCase: false,
    wholeWord: false,
    regex: false,
  })
  const [scope, setScope] = useState<string>()
  // A worktree that leaves the workspace leaves the search of all of them.
  const chosen = trees.some((tree) => tree.worktree === scope)
    ? scope
    : undefined
  const worktrees = trees
    .map((tree) => tree.worktree)
    .filter((worktree) => !chosen || worktree === chosen)
  const search = useQuery({
    ...textSearch(source, worktrees, query, flags, run.count),
    enabled: !!query && !offline,
  })
  const files = search.data?.files ?? []
  const rows: Row[] = files.flatMap((file) => {
    const id = file.worktree + '\0' + file.path
    return [
      { kind: 'file' as const, id, file },
      ...file.matches.map((match, index) => ({
        kind: 'match' as const,
        id: id + '\0' + index,
        file,
        match,
      })),
    ]
  })
  const { ref: list, items } = useVirtualRows({
    ids: rows.map((row) => row.id),
    kindOf: (index) => rows[index]!.kind,
    fallback: 48,
  })
  const state =
    !query || offline || search.error
      ? 'idle'
      : search.fetchStatus === 'fetching'
        ? 'searching'
        : 'done'
  const toggle = (key: keyof SearchFlags) =>
    setFlags((current) => ({ ...current, [key]: !current[key] }))
  const nameOf = (file: SearchFile) => {
    const names = file.path.split('/')
    return {
      name: names.at(-1)!,
      folder: displayPath(
        childPath(
          trees.length > 1 ? file.worktree : '',
          names.slice(0, -1).join('/'),
        ),
      ),
    }
  }
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', hidden && 'hidden')}>
      <TopBar title="Search" detail={title} back={back} />
      <div className="flex shrink-0 items-center gap-1 border-b border-hairline p-3 pr-1">
        <Input
          autoFocus
          type="search"
          enterKeyHint="search"
          aria-label="Text to find"
          placeholder="Find text in the files"
          className="h-12 min-w-0 flex-1 px-3 text-lg"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // An Enter that the IME takes ends its composition and does not
            // search. The Search key of a soft keyboard, such as Gboard,
            // commits the word and then gives the Enter.
            if (event.key !== 'Enter' || !localKey(event.nativeEvent)) return
            event.preventDefault()
            const next = event.currentTarget.value
            setRun((current) => ({ query: next, count: current.count + 1 }))
          }}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
        />
        <IconAction
          label="Clear"
          icon={X}
          action={() => {
            setText('')
            setRun((current) => ({ ...current, query: '' }))
          }}
          disabled={!text}
        />
      </div>
      <div
        role="group"
        aria-label="Search options"
        className="flex shrink-0 items-center gap-1 border-b border-hairline px-2"
      >
        <IconAction
          label="Match case"
          icon={CaseSensitive}
          action={() => toggle('matchCase')}
          pressed={flags.matchCase}
        />
        <IconAction
          label="Match whole word"
          icon={WholeWord}
          action={() => toggle('wholeWord')}
          pressed={flags.wholeWord}
        />
        <IconAction
          label="Use regular expression"
          icon={Regex}
          action={() => toggle('regex')}
          pressed={flags.regex}
        />
      </div>
      {trees.length > 1 && (
        <WorktreeSelect trees={trees} value={chosen} choose={setScope} />
      )}
      {/* One height for each state, so that the matches do not move. */}
      <p
        role="status"
        className="flex h-12 shrink-0 items-center px-4 text-sm text-muted-foreground tabular-nums"
      >
        <span className="line-clamp-2">
          {searchStatus(state, files, !!search.data?.truncated)}
        </span>
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-hairline">
        {search.error && !offline && (
          <Failure error={search.error} retry={() => void search.refetch()} />
        )}
        <ul ref={list} aria-label="Results">
          {items.map((item) => {
            if (item.kind === 'space')
              return (
                <li
                  key={item.key}
                  aria-hidden
                  style={{ height: item.height }}
                />
              )
            const row = rows[item.index]!
            const { name, folder } = nameOf(row.file)
            if (row.kind === 'file')
              return (
                <li
                  key={row.id}
                  data-row-id={row.id}
                  className="flex h-10 min-w-0 items-center gap-2 bg-chrome px-4 text-sm"
                >
                  <span className="shrink-0 font-medium">{name}</span>
                  {folder && (
                    <span
                      dir="rtl"
                      className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground"
                    >
                      <bdi>{folder}</bdi>
                    </span>
                  )}
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                    {row.file.matches.length}
                  </span>
                </li>
              )
            const { match } = row
            return (
              <li key={row.id} data-row-id={row.id}>
                <Button
                  variant="ghost"
                  className="relative h-12 w-full min-w-0 justify-start gap-3 rounded-none px-4 text-start font-normal"
                  onClick={() =>
                    open(row.file.worktree, match.path, {
                      line: match.line,
                      column: match.column,
                    })
                  }
                >
                  <span className="min-w-8 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
                    <span className="sr-only">{name}, line </span>
                    {match.line}
                    <span className="sr-only">: </span>
                  </span>
                  <MatchPreview match={match} className="text-sm" />
                </Button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
