import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Regex,
  WholeWord,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { Platform } from '@/shared/lib'
import {
  ErrorMark,
  Input,
  TooltipProvider,
  type TerminalFind,
  type TerminalFindOptions,
  type TerminalFindResults,
} from '@/shared/ui'
import { commandKey } from '../../model/command-input'
import { countText } from '../../model/match-count'
import { queryError, terminalFindKey } from '../../model/terminal-find'
import { FindButton, findFieldClass } from '../find/find-controls'

interface TerminalFindBarProps {
  find: RefObject<TerminalFind | undefined>
  platform: Platform
  /** A new number for each request to open the bar, which selects its query. */
  ask: number
  /** Closes the bar, which then gives the focus back to the terminal. */
  onClose: () => void
}

/**
 * The find bar of a terminal, over its top right corner, with the controls
 * of the find bar of the editor (docs/architecture/terminals.md, "Find").
 * The find follows the query and the options while the user types, after
 * the IME ends a composition.
 */
export function TerminalFindBar({
  find,
  platform,
  ask,
  onClose,
}: TerminalFindBarProps) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<TerminalFindOptions>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  })
  const [composing, setComposing] = useState(false)
  const [results, setResults] = useState<TerminalFindResults>()
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const error = queryError(query, options.regex)
  const valid = !!query && !error

  useEffect(() => find.current?.onResults(setResults), [find])
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [ask])
  // The find of the terminal keeps one find of each query and options, so
  // this effect runs it once for each change, also for a new terminal.
  useEffect(() => {
    if (composing) return
    if (valid) find.current?.find(query, options)
    else find.current?.clear()
  }, [find, query, options, composing, valid])

  const step = (direction: 'previous' | 'next') => {
    if (valid) find.current?.find(query, options, direction)
  }
  const toggle = (option: keyof TerminalFindOptions) =>
    setOptions((current) => ({ ...current, [option]: !current[option] }))

  return (
    <TooltipProvider>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The keys of its field and buttons bubble here. */}
      <div
        data-terminal-find
        className="absolute top-1 right-2 z-10 flex w-96 max-w-full items-center gap-1 rounded-md border border-border bg-chrome p-1 font-sans text-ui text-chrome-foreground shadow-overlay"
        onKeyDown={(event) => {
          // A key of an IME composition is not a command: Enter confirms
          // the text, and Escape cancels it.
          if (!commandKey(event.nativeEvent, true)) return
          const action = terminalFindKey(event.nativeEvent, platform)
          // Enter on a button presses the button.
          if (
            !action ||
            (event.key === 'Enter' && event.target !== input.current)
          )
            return
          event.preventDefault()
          // A held key steps through the matches, and closes or selects once.
          if (action === 'previous' || action === 'next') step(action)
          else if (event.repeat) return
          else if (action === 'close') onClose()
          else {
            // WebKit does not move the focus to an input on select() alone.
            input.current?.focus()
            input.current?.select()
          }
        }}
      >
        <Input
          ref={input}
          aria-label="Find in terminal"
          placeholder="Find"
          value={query}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={findFieldClass}
          onChange={(event) => {
            // WebKitGTK can omit compositionstart or compositionend.
            const input = event.nativeEvent
            if (input instanceof InputEvent) setComposing(input.isComposing)
            setQuery(event.target.value)
          }}
          onBlur={() => setComposing(false)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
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
          {valid && results ? countText(results) : ''}
        </span>
        <FindButton
          label="Previous match"
          shortcut="Enter"
          platform={platform}
          onClick={() => step('previous')}
        >
          <ChevronUp className="size-icon" aria-hidden />
        </FindButton>
        <FindButton
          label="Next match"
          shortcut="shift+Enter"
          platform={platform}
          onClick={() => step('next')}
        >
          <ChevronDown className="size-icon" aria-hidden />
        </FindButton>
        <FindButton
          label="Match case"
          platform={platform}
          pressed={options.caseSensitive}
          onClick={() => toggle('caseSensitive')}
        >
          <CaseSensitive className="size-icon" aria-hidden />
        </FindButton>
        <FindButton
          label="Whole word"
          platform={platform}
          pressed={options.wholeWord}
          onClick={() => toggle('wholeWord')}
        >
          <WholeWord className="size-icon" aria-hidden />
        </FindButton>
        <FindButton
          label="Regular expression"
          platform={platform}
          pressed={options.regex}
          onClick={() => toggle('regex')}
        >
          <Regex className="size-icon" aria-hidden />
        </FindButton>
        <FindButton
          label="Close"
          shortcut="Escape"
          platform={platform}
          onClick={onClose}
        >
          <X className="size-icon" aria-hidden />
        </FindButton>
      </div>
    </TooltipProvider>
  )
}
