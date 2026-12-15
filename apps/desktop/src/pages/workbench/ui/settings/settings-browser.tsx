import {
  FileCode2,
  GitBranch,
  Keyboard,
  ListFilter,
  Palette,
  Search,
  Server,
  SquareTerminal,
  X,
} from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/shared/lib'
import { IconButton, Input } from '@/shared/ui'
import { ChoiceButton } from '../command-palette/command-palette'

const groups = [
  { id: 'appearance', name: 'Appearance', icon: Palette, items: ['theme'] },
  { id: 'editor', name: 'Editor', icon: FileCode2, items: ['languages'] },
  {
    id: 'terminal',
    name: 'Terminal',
    icon: SquareTerminal,
    items: ['profile', 'external', 'reader'],
  },
  { id: 'git', name: 'Source Control', icon: GitBranch, items: ['worktrees'] },
  { id: 'engine', name: 'Engine', icon: Server, items: ['access', 'idle'] },
  { id: 'keyboard', name: 'Keyboard', icon: Keyboard, items: ['shortcuts'] },
] as const
type Item = (typeof groups)[number]['items'][number]

interface Setting {
  label: string
  hint: string
  terms?: string
  wide?: boolean
  inputId?: string
  control: ReactNode
}

/** Keep form state while a filter hides a setting, including an unfinished extension. */
export function SettingsBrowser({
  items,
  problem,
}: {
  items: Record<Item, Setting | undefined>
  problem?: string
}) {
  const prefix = useId()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const available = groups.filter((group) =>
    group.items.some((id) => items[id]),
  )
  const options = [
    { id: 'all', name: 'All settings', icon: ListFilter },
    ...available,
  ]
  const current = options.some((option) => option.id === filter)
    ? filter
    : 'all'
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
  function clear() {
    setQuery('')
    search.current?.focus()
  }
  return (
    <div className="@container h-full bg-editor text-foreground">
      <div className="mx-auto grid h-full max-w-5xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-x-6 px-4 @lg:px-6 @3xl:grid-cols-[auto_minmax(0,1fr)] @3xl:px-8">
        <h1 className="hidden self-center text-xl font-semibold @3xl:block">
          Settings
        </h1>
        <div className="grid min-w-0 gap-3 border-b border-hairline py-4 @3xl:py-5">
          <div className="flex min-w-0 items-center justify-between gap-3 @3xl:hidden">
            <h1 className="text-lg font-semibold">Settings</h1>
            <ChoiceButton
              label="Settings category"
              value={current}
              choose={select}
              options={options}
              className="max-w-1/2"
            />
          </div>
          <div className="relative flex items-center">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 size-icon text-muted-foreground"
            />
            <Input
              ref={search}
              aria-label="Search settings"
              placeholder="Search settings"
              data-tab-focus={visible.has('theme') ? undefined : ''}
              className="h-9 px-9"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setFilter('all')
                results.current?.scrollTo(0, 0)
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Escape' &&
                  query &&
                  !event.nativeEvent.isComposing
                ) {
                  event.stopPropagation()
                  event.preventDefault()
                  clear()
                }
              }}
            />
            {query && (
              <IconButton
                icon={X}
                label="Clear settings search"
                className="absolute right-1.5"
                onClick={clear}
              />
            )}
          </div>
          {problem && (
            <p role="alert" className="text-xs wrap-anywhere text-destructive">
              {problem}
            </p>
          )}
        </div>
        <nav
          aria-label="Settings categories"
          className="hidden w-44 flex-col gap-1 overflow-y-auto py-5 pr-1 @3xl:flex"
        >
          {options.map(({ id, name, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={current === id}
              className="flex min-h-8 shrink-0 items-center gap-2.5 rounded-md border-l-2 border-transparent px-2.5 text-left text-ui text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-indicator aria-pressed:bg-selection aria-pressed:font-medium aria-pressed:text-foreground"
              onClick={() => select(id)}
            >
              <Icon aria-hidden className="size-icon shrink-0" />
              {name}
            </button>
          ))}
        </nav>
        <div
          ref={results}
          className="@container/content min-w-0 overflow-y-auto pb-8"
        >
          {!visible.size && (
            <p role="status" className="py-6 text-muted-foreground">
              No matching settings.
            </p>
          )}
          {available.map((group) => (
            <section
              key={group.id}
              hidden={!group.items.some((id) => visible.has(id))}
              className="border-b border-hairline py-5 last:border-b-0"
            >
              <h2 className="mb-3 text-lg font-semibold">{group.name}</h2>
              <div className="grid min-w-0 gap-5 px-0.5">
                {group.items.map(
                  (id) =>
                    items[id] && (
                      <SettingRow
                        key={id}
                        id={prefix + id}
                        hidden={!visible.has(id)}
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
  item,
}: {
  id: string
  hidden: boolean
  item: Setting
}) {
  const { label, hint, inputId, wide, control } = item
  const title = id + '-label'
  const description = (inputId ?? id) + '-hint'
  return (
    <div
      hidden={hidden}
      role="group"
      aria-labelledby={title}
      aria-describedby={description}
    >
      <div
        className={cn(
          'grid grid-cols-1 gap-x-5 gap-y-2',
          !wide && '@lg/content:grid-cols-2',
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
          <p id={description} className="text-xs text-muted-foreground">
            {hint}
          </p>
        </div>
        <div className="grid min-w-0 content-start gap-2">{control}</div>
      </div>
    </div>
  )
}
