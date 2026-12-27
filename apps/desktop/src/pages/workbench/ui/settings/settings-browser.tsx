import {
  Bot,
  FileCode2,
  GitBranch,
  Keyboard,
  ListFilter,
  Palette,
  Plug,
  Server,
  SquareTerminal,
} from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SettingsRequest } from '../../model/settings'
import { cn } from '@/shared/lib'
import { SettingsSearch } from './settings-search'
import { ChoiceButton } from '../command-palette/command-palette'

const groups = [
  { id: 'appearance', name: 'Appearance', icon: Palette, items: ['theme'] },
  {
    id: 'editor',
    name: 'Editor',
    icon: FileCode2,
    items: [
      'previews',
      'editorFontFamily',
      'editorFontSize',
      'editorLineHeight',
      'editorWordWrap',
      'editorTabSize',
      'editorWhitespace',
      'languages',
    ],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    icon: SquareTerminal,
    items: [
      'profile',
      'external',
      'terminalDefaultAppExtensions',
      'reader',
      'terminalFontFamily',
      'terminalFontSize',
      'terminalLineHeight',
      'terminalScrollback',
      'terminalCursorStyle',
    ],
  },
  {
    id: 'harnesses',
    name: 'Agents',
    icon: Bot,
    items: ['claude', 'codex', 'agy', 'launches'],
  },
  { id: 'plugins', name: 'Plugins', icon: Plug, items: ['mail', 'statusLine'] },
  { id: 'git', name: 'Source Control', icon: GitBranch, items: ['worktrees'] },
  {
    id: 'engine',
    name: 'Engine',
    icon: Server,
    items: ['access', 'sharing', 'idle'],
  },
  { id: 'hotkeys', name: 'Hotkeys', icon: Keyboard, items: ['hotkeys'] },
] as const
type Item = (typeof groups)[number]['items'][number]

interface Setting {
  label: string
  hint: string
  terms?: string
  compact?: boolean
  wide?: boolean
  /** A section supplies its own labels and runs only while visible. */
  section?: boolean
  showHint?: boolean
  overrides?: ReactNode
  overridesLabel?: string
  inputId?: string
  control: ReactNode
}

/** Keep form state while a filter hides a setting, including an unfinished extension. */
export function SettingsBrowser({
  items,
  harnessInfo,
  problem,
  request,
}: {
  items: Record<Item, Setting | undefined>
  harnessInfo?: ReactNode
  problem?: string
  request?: SettingsRequest
}) {
  const prefix = useId()
  const [filter, setFilter] = useState<string>(
    request?.category ?? 'appearance',
  )
  const [query, setQuery] = useState('')
  const [previous, setPrevious] = useState(request)
  if (request !== previous) {
    setPrevious(request)
    if (request?.category) {
      setFilter(request.category)
      setQuery('')
    }
  }
  const results = useRef<HTMLDivElement>(null)
  const available = groups.filter((group) =>
    group.items.some((id) => items[id]),
  )
  const options = [
    ...available,
    { id: 'all', name: 'All settings', icon: ListFilter },
  ]
  const searching = query.trim().length > 0
  const current = searching
    ? 'all'
    : options.some((option) => option.id === filter)
      ? filter
      : 'appearance'
  const words = query.trim().toLowerCase().split(/\s+/)
  const visible = new Set<Item>()
  for (const group of available) {
    if (current !== 'all' && group.id !== current) continue
    for (const id of group.items) {
      const item = items[id]
      if (!item) continue
      const text = [group.name, item.label, item.hint, item.terms]
        .join(' ')
        .toLowerCase()
      if (words.every((word) => text.includes(word))) visible.add(id)
    }
  }
  function select(id: string) {
    setFilter(id)
    setQuery('')
    results.current?.scrollTo(0, 0)
  }
  useLayoutEffect(() => {
    if (request?.category) results.current?.scrollTo(0, 0)
  }, [request])
  return (
    <div className="@container/settings h-full bg-editor text-foreground">
      <div className="mx-auto grid h-full max-w-5xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-x-10 px-4 @lg:px-6 @3xl:grid-cols-[auto_minmax(0,1fr)] @3xl:grid-rows-1 @3xl:px-8">
        <div className="flex min-w-0 flex-col gap-3 py-4 @3xl:w-52 @3xl:py-8">
          <div className="flex min-h-8 items-center justify-between gap-3">
            <h1 className="text-xl font-semibold">Settings</h1>
            <ChoiceButton
              label="Settings category"
              value={current}
              choose={select}
              options={options}
              className="max-w-1/2 @3xl:hidden"
            />
          </div>
          <SettingsSearch
            subject="settings"
            value={query}
            onChange={(value) => {
              setQuery(value)
              results.current?.scrollTo(0, 0)
            }}
          />
          <nav
            aria-label="Settings categories"
            className="hidden min-h-0 flex-col gap-1 overflow-y-auto @3xl:flex"
          >
            {options.map(({ id, name, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={!searching && current === id}
                className="flex min-h-9 shrink-0 items-center gap-2.5 rounded-md border-l-2 border-transparent px-2.5 text-left text-ui text-muted-foreground last:mt-3 hover:bg-hover hover:text-foreground focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-indicator aria-pressed:bg-selection aria-pressed:font-medium aria-pressed:text-foreground"
                onClick={() => select(id)}
              >
                <Icon aria-hidden className="size-icon shrink-0" />
                {name}
              </button>
            ))}
          </nav>
        </div>
        {/* Keep absolutely positioned hints inside the results scroller.
            Otherwise they increase the scroll height of the entire tab group.
            The scroller is the content area of the tab: it takes the focus
            when the tab opens or the user presses it, and the arrow keys
            scroll it, as in the Welcome tab. */}
        <div
          ref={results}
          role="region"
          aria-label="Settings"
          tabIndex={0}
          data-tab-focus
          className="@container/content relative min-h-0 min-w-0 overflow-y-auto overscroll-contain px-1 pb-8 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset @3xl:pt-8"
        >
          {problem && (
            <p
              role="alert"
              className="pt-4 text-xs wrap-anywhere text-destructive"
            >
              {problem}
            </p>
          )}

          {!visible.size && (
            <p role="status" className="py-6 text-muted-foreground">
              No matching settings.
            </p>
          )}
          {available.map((group) => (
            <section
              key={group.id}
              hidden={!group.items.some((id) => visible.has(id))}
              className="pb-8"
            >
              <h2
                className={cn(
                  'min-h-11 items-center border-b border-hairline pb-3 text-xl font-semibold',
                  current === 'all' ? 'flex' : 'hidden @3xl/settings:flex',
                )}
              >
                {group.name}
              </h2>
              {group.id === 'harnesses' && harnessInfo}
              <div className="grid min-w-0 divide-y divide-hairline">
                {group.items.map(
                  (id) =>
                    items[id] && (
                      <SettingRow
                        key={id}
                        id={prefix + id}
                        hidden={!visible.has(id)}
                        searching={searching}
                        item={items[id]}
                      />
                    ),
                )}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

function SettingRow({
  id,
  hidden,
  searching,
  item,
}: {
  id: string
  searching: boolean
  hidden: boolean
  item: Setting
}) {
  const { label, hint, inputId, wide, control } = item
  const [expanded, setExpanded] = useState(false)
  const title = id + '-label'
  const description = (inputId ?? id) + '-hint'
  if (item.section)
    return hidden ? null : (
      <div
        role="group"
        aria-label={label}
        aria-describedby={description}
        className="min-w-0 py-5"
      >
        <p className="sr-only" id={description}>
          {hint}
        </p>
        {control}
      </div>
    )
  return (
    <div
      hidden={hidden}
      className="py-5"
      role="group"
      aria-labelledby={title}
      aria-describedby={description}
    >
      <div
        className={cn(
          'grid grid-cols-1 items-center gap-x-5 gap-y-3',
          !wide && !item.compact && '@lg/content:grid-cols-2',
          item.compact && 'grid-cols-[minmax(0,1fr)_auto]',
        )}
      >
        <div className="grid content-start gap-1">
          {inputId ? (
            <label id={title} htmlFor={inputId} className="font-medium">
              {label}
            </label>
          ) : (
            <span id={title} className="font-medium">
              {label}
            </span>
          )}
          <p
            id={description}
            className={
              item.showHint ? 'text-xs text-muted-foreground' : 'sr-only'
            }
          >
            {hint}
          </p>
        </div>
        <div className="grid min-w-0 content-start gap-2">{control}</div>
      </div>
      {item.overrides && (
        <details
          className="mt-3"
          open={searching || expanded}
          onToggle={(event) => {
            if (!searching) setExpanded(event.currentTarget.open)
          }}
        >
          <summary className="min-h-7 cursor-pointer content-center text-ui text-muted-foreground hover:text-foreground focus-visible:outline-ring">
            {item.overridesLabel ?? 'Workspace and project profiles'}
          </summary>
          <div className="mt-2 grid min-w-0 grid-cols-1 items-center gap-x-5 gap-y-2 @lg/content:grid-cols-2">
            {item.overrides}
          </div>
        </details>
      )}
    </div>
  )
}
