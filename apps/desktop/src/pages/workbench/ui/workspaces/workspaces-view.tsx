import { Folder, FolderOpen, Layers, Plus } from 'lucide-react'
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { cn, errorText } from '@/shared/lib'
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
} from '@/shared/ui'
import { localKey } from '../../model/command-input'
import { displayPath } from '../../model/display-path'
import {
  forgetBlocked,
  workspaceFacts,
  workspacesFocus,
  type WorkspaceAction,
  type WorkspaceEntry,
  type WorkspaceGroup,
  type WorkspaceList,
  type WorkspacesReveal,
} from '../../model/workspace-list'
import { ServerUpdate } from '../engines/server-update'
import { SideBarSection } from '../side-bar/side-bar-section'

interface WorkspacesViewProps {
  list: WorkspaceList
  engineName: (engine: string | null) => string
  /** Shows the failure of an action in the status bar. */
  onError: (message: string) => void
  /** Asks for the name of a new workspace on the engine of the group. */
  onNewWorkspace?: (group: WorkspaceGroup) => void
  /** Picks a folder of the engine of the group, which opens. */
  onOpenFolder?: (group: WorkspaceGroup) => void
  /** Opens Settings > Engine. */
  onEngineSettings?: () => void
  /** The reveal that a command asked for, which the view takes once. */
  reveal?: WorkspacesReveal
  /** Hears that the view took the reveal. */
  onRevealed?: () => void
  /** Whether the remote engine of the window is older than the app. */
  serverUpdate?: boolean
}

/**
 * The Workspaces view (`docs/architecture/workbench.md`, "Workspaces view"):
 * the recent workspaces of the local engine, open windows and saved remote
 * engines, in one section for each engine, the local engine first. A click
 * or Enter shows a workspace, with no question. A local engine that does
 * not run shows Start, and the header of an engine that answers has New
 * workspace and Open folder.
 */
export function WorkspacesView({
  list,
  engineName,
  reveal,
  serverUpdate,
  ...actions
}: WorkspacesViewProps) {
  if (list.groups.length === 0)
    return <EmptyState icon={Layers} title="No recent workspaces" />
  return (
    <div className="py-1">
      {list.groups.map((group) => (
        <EngineGroup
          key={group.engine ?? ''}
          group={group}
          name={engineName(group.engine)}
          list={list}
          // Only the section of the engine of the window takes a reveal.
          reveal={group.current ? reveal : undefined}
          serverUpdate={group.current && serverUpdate}
          {...actions}
        />
      ))}
    </div>
  )
}

/**
 * The section of one engine. When Start of a local engine that did not run
 * had the focus, the focus goes to the first row of the engine, or to its
 * header when it has no rows, once the engine runs, and not to the page.
 * A reveal opens the section and gives the focus to its target.
 */
function EngineGroup({
  group,
  name,
  list,
  onError,
  onNewWorkspace,
  onOpenFolder,
  onEngineSettings,
  reveal,
  onRevealed,
  serverUpdate,
}: Omit<WorkspacesViewProps, 'engineName'> & {
  group: WorkspaceGroup
  name: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const rescue = useRef(false)
  // The workspace of the row that has the keyboard focus.
  const focusedRow = useRef<string>(undefined)
  const stopped = group.stopped === true
  const [open, setOpen] = useState(true)
  // A reveal opens a folded section first, so that its row can show.
  const [taken, setTaken] = useState<WorkspacesReveal>()
  if (reveal && reveal.request !== taken?.request) {
    setTaken(reveal)
    setOpen(true)
  }
  // The header has the focus of a reveal while the section waits for the
  // answer that can bring the row of the reveal; a blur of the header ends
  // the wait.
  const waiting = useRef(false)
  const stopWaiting = useRef<AbortController>(undefined)
  function wait(header: HTMLElement | null | undefined, waits: boolean) {
    stopWaiting.current?.abort()
    waiting.current = waits && !!header
    if (!waiting.current || !header) return
    const stop = new AbortController()
    stopWaiting.current = stop
    header.addEventListener(
      'blur',
      () => {
        waiting.current = false
        stop.abort()
      },
      { signal: stop.signal },
    )
  }
  function place(target: WorkspacesReveal['target']) {
    const focus = workspacesFocus([group], target)
    const row =
      focus?.row === undefined
        ? undefined
        : box.current?.querySelector<HTMLElement>(
            `[role="option"][data-key="${CSS.escape(focus.row)}"]`,
          )
    return { row, waits: focus?.waiting === true }
  }
  const takeReveal = useEffectEvent((target: WorkspacesReveal['target']) => {
    onRevealed?.()
    const { row, waits } = place(target)
    const header = box.current?.querySelector<HTMLElement>('h3 button')
    if (row) row.focus()
    else header?.focus()
    wait(header, !row && waits)
  })
  useLayoutEffect(() => {
    if (taken) takeReveal(taken.target)
  }, [taken])
  // The row comes with the answer: it takes the focus only while the focus
  // stays on the header, so that an answer never moves a focus that the
  // user moved.
  useLayoutEffect(() => {
    if (!waiting.current) return
    const header = box.current?.querySelector<HTMLElement>('h3 button')
    const { row, waits } = place('workspace')
    // The wait ends before the row takes the focus from the header.
    const still = document.activeElement === header
    wait(header, still && !row && waits)
    if (still) row?.focus()
  })
  useLayoutEffect(() => {
    if (stopped || !rescue.current) return
    rescue.current = false
    const focused = document.activeElement
    if (focused && focused !== document.body) return
    const target =
      box.current?.querySelector<HTMLElement>(
        '[role="option"][tabindex="0"]',
      ) ?? box.current?.querySelector<HTMLElement>('h3 button')
    target?.focus()
  }, [stopped])
  // A new answer can take the focused row away, also with all the rows of
  // its section: the focus goes to the first row, or to the header, and not
  // to the page.
  useLayoutEffect(() => {
    const key = focusedRow.current
    if (key === undefined) return
    const rows = group.error || stopped ? [] : group.entries
    if (rows.some((entry) => entry.key === key)) return
    focusedRow.current = undefined
    const focused = document.activeElement
    if (focused && focused !== document.body) return
    const target =
      box.current?.querySelector<HTMLElement>(
        '[role="option"][tabindex="0"]',
      ) ?? box.current?.querySelector<HTMLElement>('h3 button')
    target?.focus()
  })
  const answers = !stopped && !group.checking && !group.error
  return (
    <div ref={box} className="contents">
      <SideBarSection
        title={name}
        count={answers ? group.entries.length : undefined}
        busy={group.refreshing}
        open={open}
        onOpenChange={setOpen}
        actions={
          (answers || serverUpdate) && (
            <span className="flex items-center gap-0.5">
              {serverUpdate && <ServerUpdate />}
              {answers && onNewWorkspace && list.create && (
                <IconButton
                  icon={Plus}
                  label={`New workspace on ${name}`}
                  onClick={() => onNewWorkspace(group)}
                />
              )}
              {answers && onOpenFolder && list.openFolder && (
                <IconButton
                  icon={FolderOpen}
                  label={`Open folder on ${name}`}
                  onClick={() => onOpenFolder(group)}
                />
              )}
            </span>
          )
        }
      >
        {group.checking ? (
          <p role="status" className="px-3 py-1 text-ui text-muted-foreground">
            Checking…
          </p>
        ) : stopped ? (
          <StoppedEngine
            start={list.start}
            onError={onError}
            onStart={(focused) => (rescue.current = focused)}
          />
        ) : group.error ? (
          <div className="grid justify-items-start gap-1 px-3 py-1">
            <p className="text-ui wrap-anywhere text-muted-foreground">
              {group.error}
            </p>
            {group.settings && onEngineSettings ? (
              <Button size="sm" variant="outline" onClick={onEngineSettings}>
                Engine settings
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Retry ${name}`}
                onClick={list.refresh}
              >
                Retry
              </Button>
            )}
          </div>
        ) : group.entries.length ? (
          <WorkspaceRows
            group={group}
            label={name}
            list={list}
            onError={onError}
            onRowFocus={(key) => (focusedRow.current = key)}
          />
        ) : (
          <p className="px-3 py-1 text-ui text-muted-foreground">
            No recent workspaces
          </p>
        )}
      </SideBarSection>
    </div>
  )
}

/**
 * The body of a local engine that does not run, which only Start starts.
 * `onStart` hears whether Start had the focus.
 */
function StoppedEngine({
  start,
  onError,
  onStart,
}: {
  start?: () => Promise<void>
  onError: (message: string) => void
  onStart: (focused: boolean) => void
}) {
  const [starting, setStarting] = useState(false)
  return (
    <div className="grid justify-items-start gap-1 px-3 py-1">
      <p role="status" className="text-ui text-muted-foreground">
        {starting ? 'Starting…' : 'Not running'}
      </p>
      {start && (
        <Button
          size="sm"
          variant="outline"
          aria-disabled={starting || undefined}
          onClick={(event) => {
            if (starting) return
            onStart(event.currentTarget === document.activeElement)
            setStarting(true)
            void start()
              .catch((error: unknown) => onError(errorText(error)))
              .finally(() => setStarting(false))
          }}
        >
          Start
        </Button>
      )}
    </div>
  )
}

/** The workspaces of one engine, a list with one tab stop, as the Explorer. */
function WorkspaceRows({
  group,
  label,
  list,
  onError,
  onRowFocus,
}: {
  group: WorkspaceGroup
  label: string
  list: WorkspaceList
  onError: (message: string) => void
  /** Hears the workspace of the row that gets the focus, or none. */
  onRowFocus: (key: string | undefined) => void
}) {
  const { entries } = group
  // The active row is a workspace, not a place in the list, so that it
  // stays when a new read of the list moves it. A workspace that leaves the
  // list gives the place to the first row.
  const [active, setActive] = useState<string>()
  const [menu, setMenu] = useState<WorkspaceEntry>()
  const items = useRef(new Map<string, HTMLLIElement>())
  const current = Math.max(
    entries.findIndex((entry) => entry.key === active),
    0,
  )
  function focus(index: number) {
    setActive(entries[index].key)
    items.current.get(entries[index].key)?.focus()
  }
  function run(action: WorkspaceAction, entry: WorkspaceEntry) {
    void action(group, entry).catch((error: unknown) =>
      onError(errorText(error)),
    )
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLUListElement>) {
    if (!localKey(event.nativeEvent, event.key === 'F10')) return
    const entry = entries[current]
    if (!entry) return
    switch (event.key) {
      case 'ArrowDown':
        focus(Math.min(current + 1, entries.length - 1))
        break
      case 'ArrowUp':
        focus(Math.max(current - 1, 0))
        break
      case 'Home':
        focus(0)
        break
      case 'End':
        focus(entries.length - 1)
        break
      case 'Enter':
        run(list.switchTo, entry)
        break
      case 'ContextMenu':
      case 'F10': {
        // WebKit sends no contextmenu event for these keys: open the menu
        // at the row, as a right click there would.
        const item = items.current.get(entry.key)
        if (!item) break
        const { left, bottom } = item.getBoundingClientRect()
        item.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: left + 16,
            clientY: bottom,
          }),
        )
        break
      }
      default:
        return
    }
    event.preventDefault()
  }
  // A menu that stays open while a new answer comes acts on the row of the
  // same workspace now, with its window and its facts, or refuses one that
  // left the list.
  const latest = menu && entries.find((entry) => entry.key === menu.key)
  const target = latest ?? menu
  function act(action: WorkspaceAction) {
    if (!menu) return
    if (!latest) onError(`${menu.name} is no longer a recent workspace.`)
    else run(action, latest)
  }
  const blocked = target && forgetBlocked(target)
  return (
    <ContextMenu>
      <ContextMenuTrigger
        onContextMenuCapture={(event) => {
          const item = (event.target as Element).closest<HTMLElement>(
            '[role="option"]',
          )
          const index = entries.findIndex(
            (entry) => entry.key === item?.dataset.key,
          )
          if (index < 0) {
            event.stopPropagation()
            event.preventDefault()
            return
          }
          focus(index)
          setMenu(entries[index])
        }}
      >
        <ul
          role="listbox"
          aria-label={label}
          // The rows of the last answer, until the fresh one replaces them.
          aria-busy={group.refreshing || undefined}
          onKeyDown={onKeyDown}
          className="select-none"
        >
          {entries.map((entry, index) => {
            const facts = workspaceFacts(entry)
            const Icon = entry.file ? Layers : Folder
            return (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- The list takes the keys of its options.
              <li
                key={entry.key}
                data-key={entry.key}
                ref={(element) => {
                  if (element) items.current.set(entry.key, element)
                  else items.current.delete(entry.key)
                }}
                role="option"
                aria-selected={index === current}
                aria-current={entry.window === 'this' || undefined}
                tabIndex={index === current ? 0 : -1}
                onFocus={() => {
                  setActive(entry.key)
                  onRowFocus(entry.key)
                }}
                // A row that a new answer takes away gives no blur with a
                // new target: its section then moves the focus.
                onBlur={(event) => {
                  if (event.relatedTarget) onRowFocus(undefined)
                }}
                onClick={() => {
                  focus(index)
                  run(list.switchTo, entry)
                }}
                // The facts go under the name, after the column of the icon.
                className={cn(
                  'grid min-h-row grid-cols-[auto_minmax(0,1fr)] content-center items-center gap-x-1.5 py-0.5 pr-2 pl-4 text-ui outline-none',
                  'hover:bg-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
                )}
              >
                <Icon
                  aria-hidden
                  strokeWidth={1.75}
                  className="size-icon text-subtle-foreground"
                />
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span
                    className={cn(
                      'max-w-full shrink-0 truncate text-foreground',
                      entry.window === 'this' && 'font-medium',
                    )}
                  >
                    {entry.name}
                  </span>
                  <span
                    dir="rtl"
                    className="min-w-0 truncate text-xs text-muted-foreground"
                  >
                    <bdi>{displayPath(entry.path)}</bdi>
                  </span>
                </span>
                {facts.length > 0 && (
                  <span className="col-start-2 truncate text-xs text-muted-foreground">
                    {facts.join(' · ')}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      </ContextMenuTrigger>
      <ContextMenuContent
        finalFocus={() =>
          (menu && items.current.get(menu.key)) ??
          items.current.get(entries[current]?.key ?? '') ??
          null
        }
      >
        {target && (
          <>
            <ContextMenuItem
              disabled={target.window === 'this'}
              onClick={() => act(list.switchTo)}
            >
              Switch to workspace
            </ContextMenuItem>
            <ContextMenuItem
              disabled={target.window === 'this'}
              onClick={() => act(list.openInWindow)}
            >
              Open in new window
            </ContextMenuItem>
            {target.sharing === 'shared' && list.hide && (
              <ContextMenuItem onClick={() => act(list.hide!)}>
                Hide from other devices
              </ContextMenuItem>
            )}
            {target.sharing === 'hidden' && list.show && (
              <ContextMenuItem onClick={() => act(list.show!)}>
                Show to other devices
              </ContextMenuItem>
            )}
            {target.sharing === 'notShared' && list.share && (
              <ContextMenuItem onClick={() => act(list.share!)}>
                Share with other devices
              </ContextMenuItem>
            )}
            <ContextMenuItem
              disabled={blocked !== undefined}
              onClick={() => act(list.forget)}
              className={cn(blocked && 'h-auto flex-col items-start py-1')}
            >
              Remove from recent
              {blocked && <span className="text-xs">{blocked}</span>}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
