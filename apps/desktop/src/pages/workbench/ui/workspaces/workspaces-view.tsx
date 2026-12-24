import { Folder, Layers } from 'lucide-react'
import { useRef, useState } from 'react'
import { cn, errorText } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  EmptyState,
} from '@/shared/ui'
import { localKey } from '../../model/command-input'
import { displayPath } from '../../model/display-path'
import {
  forgetBlocked,
  workspaceFacts,
  type WorkspaceAction,
  type WorkspaceEntry,
  type WorkspaceGroup,
  type WorkspaceList,
} from '../../model/workspace-list'
import { SideBarSection } from '../side-bar/side-bar-section'

interface WorkspacesViewProps {
  list: WorkspaceList
  engineName: (engine: string | null) => string
  /** Shows the failure of an action in the status bar. */
  onError: (message: string) => void
}

/**
 * The Workspaces view (`docs/architecture/workbench.md`, "Workspaces view"):
 * the recent workspaces of open windows and saved remote engines, in
 * one section for each engine, the local engine first. A click or Enter
 * shows a workspace, with no question.
 */
export function WorkspacesView({
  list,
  engineName,
  onError,
}: WorkspacesViewProps) {
  if (list.groups.length === 0)
    return <EmptyState icon={Layers} title="No recent workspaces" />
  return (
    <div className="py-1">
      {list.groups.map((group) => (
        <SideBarSection
          key={group.engine ?? ''}
          title={engineName(group.engine)}
          count={group.error ? undefined : group.entries.length}
        >
          {group.error ? (
            <p className="px-3 py-1 text-ui text-muted-foreground">
              {group.error}
            </p>
          ) : group.entries.length ? (
            <WorkspaceRows
              group={group}
              label={engineName(group.engine)}
              list={list}
              onError={onError}
            />
          ) : (
            <p className="px-3 py-1 text-ui text-muted-foreground">
              No recent workspaces
            </p>
          )}
        </SideBarSection>
      ))}
    </div>
  )
}

/** The workspaces of one engine, a list with one tab stop, as the Explorer. */
function WorkspaceRows({
  group,
  label,
  list,
  onError,
}: {
  group: WorkspaceGroup
  label: string
  list: WorkspaceList
  onError: (message: string) => void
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
  const blocked = menu && forgetBlocked(menu)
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
          onKeyDown={onKeyDown}
          className="select-none"
        >
          {entries.map((entry, index) => {
            const facts = workspaceFacts(entry)
            const Icon = entry.file ? Layers : Folder
            return (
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
                onFocus={() => setActive(entry.key)}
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
        {menu && (
          <>
            <ContextMenuItem
              disabled={menu.window === 'this'}
              onClick={() => run(list.switchTo, menu)}
            >
              Switch to workspace
            </ContextMenuItem>
            <ContextMenuItem
              disabled={menu.window === 'this'}
              onClick={() => run(list.openInWindow, menu)}
            >
              Open in new window
            </ContextMenuItem>
            {menu.sharing === 'shared' && list.hide && (
              <ContextMenuItem onClick={() => run(list.hide!, menu)}>
                Hide from other devices
              </ContextMenuItem>
            )}
            {menu.sharing === 'hidden' && list.show && (
              <ContextMenuItem onClick={() => run(list.show!, menu)}>
                Show to other devices
              </ContextMenuItem>
            )}
            {menu.sharing === 'notShared' && list.share && (
              <ContextMenuItem onClick={() => run(list.share!, menu)}>
                Share with other devices
              </ContextMenuItem>
            )}
            <ContextMenuItem
              disabled={blocked !== undefined}
              onClick={() => run(list.forget, menu)}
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
