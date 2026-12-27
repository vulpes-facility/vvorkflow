import { commandKey } from '../../model/command-input'
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search'
import { runScopeHandlers, type EditorView } from '@codemirror/view'
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Regex,
  Replace,
  ReplaceAll,
  WholeWord,
  X,
} from 'lucide-react'
import { useId, useState, type KeyboardEvent } from 'react'
import { countText, type MatchCount } from '../../model/match-count'
import { errorText, type Platform } from '@/shared/lib'
import { ErrorMark, Input, TooltipProvider } from '@/shared/ui'
import { FindButton, findFieldClass } from '../find/find-controls'

/**
 * The message of a regular expression that CodeMirror does not accept, or
 * undefined. `query.valid` is the authority; the flags of the compile are the
 * ones of CodeMirror, so that the message is the one of its failure.
 */
function regexpError(query: SearchQuery): string | undefined {
  if (!query.regexp || !query.search || query.valid) return undefined
  try {
    new RegExp(query.search, `mu${query.caseSensitive ? '' : 'i'}`)
  } catch (error) {
    return errorText(error)
  }
  return 'Not a valid expression'
}

/** The props of the search panel. */
export interface SearchPanelViewProps {
  view: EditorView
  platform: Platform
  /** The count of the matches, which the panel measures when the document or the selection changes. */
  count: MatchCount
  /**
   * Whether the replace row shows, which the panel keeps, so that the
   * command Replace and a rebuild of the editor can show it.
   */
  replaceOpen: boolean
  onReplaceOpen: (open: boolean) => void
}

/** The rows of the search panel. */
export function SearchPanelView({
  view,
  platform,
  count,
  replaceOpen,
  onReplaceOpen,
}: SearchPanelViewProps) {
  const query = getSearchQuery(view.state)
  const readOnly = view.state.readOnly
  const showReplace = replaceOpen && !readOnly
  const error = regexpError(query)
  const errorId = useId()

  // A field keeps its own text while the user types, and takes the query
  // when the query changes from outside, such as when the panel opens.
  const [search, setSearch] = useState(query.search)
  const [seenSearch, setSeenSearch] = useState(query.search)
  if (query.search !== seenSearch) {
    setSeenSearch(query.search)
    setSearch(query.search)
  }
  const [replace, setReplace] = useState(query.replace)
  const [seenReplace, setSeenReplace] = useState(query.replace)
  if (query.replace !== seenReplace) {
    setSeenReplace(query.replace)
    setReplace(query.replace)
  }

  function commit(
    patch: Partial<ConstructorParameters<typeof SearchQuery>[0]>,
  ) {
    view.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({
          search: query.search,
          caseSensitive: query.caseSensitive,
          regexp: query.regexp,
          wholeWord: query.wholeWord,
          literal: query.literal,
          replace: query.replace,
          ...patch,
        }),
      ),
    })
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // A key of an IME composition is not a command: Enter confirms the text,
    // and Escape cancels it. WebKit sends the confirming Enter with key code 229.
    if (!commandKey(event.nativeEvent)) return
    // The keys of the search scope: Escape, mod+F, F3, and mod+G.
    if (runScopeHandlers(view, event.nativeEvent, 'search-panel')) {
      event.preventDefault()
      return
    }
    if (
      event.key !== 'Enter' ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !(event.target instanceof HTMLInputElement) ||
      (event.shiftKey && event.target.name === 'replace')
    )
      return
    event.preventDefault()
    if (event.target.name === 'replace') replaceNext(view)
    else (event.shiftKey ? findPrevious : findNext)(view)
  }

  const text = countText(count)
  return (
    <TooltipProvider>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The keys of its fields and buttons bubble here. */}
      <div
        className="flex flex-col gap-1 p-1 text-ui text-chrome-foreground"
        onKeyDown={onKeyDown}
      >
        <div className="flex flex-wrap items-center gap-1">
          {!readOnly && (
            <FindButton
              label="Show replace"
              platform={platform}
              aria-expanded={replaceOpen}
              data-replace-toggle=""
              onClick={() => onReplaceOpen(!replaceOpen)}
            >
              {replaceOpen ? (
                <ChevronDown className="size-icon" aria-hidden />
              ) : (
                <ChevronRight className="size-icon" aria-hidden />
              )}
            </FindButton>
          )}
          <Input
            name="search"
            aria-label="Find"
            placeholder="Find"
            main-field="true"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={search}
            className={findFieldClass}
            onChange={(event) => {
              setSearch(event.target.value)
              commit({ search: event.target.value })
            }}
          />
          {error && (
            <ErrorMark
              label="Expression error"
              message={error}
              messageId={errorId}
            />
          )}
          <span
            aria-live="polite"
            className="min-w-12 text-xs text-muted-foreground tabular-nums"
          >
            {text}
          </span>
          <FindButton
            label="Previous match"
            shortcut="shift+Enter"
            platform={platform}
            onClick={() => findPrevious(view)}
          >
            <ChevronUp className="size-icon" aria-hidden />
          </FindButton>
          <FindButton
            label="Next match"
            shortcut="Enter"
            platform={platform}
            onClick={() => findNext(view)}
          >
            <ChevronDown className="size-icon" aria-hidden />
          </FindButton>
          <FindButton
            label="Match case"
            platform={platform}
            pressed={query.caseSensitive}
            onClick={() => commit({ caseSensitive: !query.caseSensitive })}
          >
            <CaseSensitive className="size-icon" aria-hidden />
          </FindButton>
          <FindButton
            label="Whole word"
            platform={platform}
            pressed={query.wholeWord}
            onClick={() => commit({ wholeWord: !query.wholeWord })}
          >
            <WholeWord className="size-icon" aria-hidden />
          </FindButton>
          <FindButton
            label="Regular expression"
            platform={platform}
            pressed={query.regexp}
            onClick={() => commit({ regexp: !query.regexp })}
          >
            <Regex className="size-icon" aria-hidden />
          </FindButton>
          <span className="ml-auto" />
          <FindButton
            label="Close"
            shortcut="Escape"
            platform={platform}
            onClick={() => closeSearchPanel(view)}
          >
            <X className="size-icon" aria-hidden />
          </FindButton>
        </div>
        {showReplace && (
          <div
            data-replace-row
            className="flex flex-wrap items-center gap-1 pl-7"
          >
            <Input
              name="replace"
              aria-label="Replace"
              placeholder="Replace"
              value={replace}
              className={findFieldClass}
              onChange={(event) => {
                setReplace(event.target.value)
                commit({ replace: event.target.value })
              }}
            />
            <FindButton
              label="Replace"
              shortcut="Enter"
              platform={platform}
              onClick={() => replaceNext(view)}
            >
              <Replace className="size-icon" aria-hidden />
            </FindButton>
            <FindButton
              label="Replace all"
              platform={platform}
              onClick={() => replaceAll(view)}
            >
              <ReplaceAll className="size-icon" aria-hidden />
            </FindButton>
          </div>
        )}
      </div>
    </TooltipProvider>
  )
}
