import { shortcutKey } from '../../model/shortcuts'
import { commandKey, localKey } from '../../model/command-input'
import {
  ChevronRight,
  Scissors,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FileTypeIcon } from '@/shared/file-icon'
import { GitStatusMark, gitStatusLabel, gitStatusTint } from '@/shared/git'
import { cn, useVirtualRows, type Platform } from '@/shared/lib'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  FileMenuItem,
  type FileLinkItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/shared/ui'
import {
  canTransfer,
  placeOf,
  revealName,
  survivingRow,
  visibleRows,
  type RowPlace,
  type TreeNode,
} from '../../model/explorer'

interface ExplorerTreeProps {
  platform: Platform
  /** The accessible name of the tree. */
  label: string
  nodes: TreeNode[]
  /** The ids of the open nodes. */
  expanded: ReadonlySet<string>
  /** Gives the ids of the open nodes after the user opens or closes one. */
  onExpandedChange: (expanded: ReadonlySet<string>) => void
  /**
   * Opens a file: in preview on a click or a keyboard open, and as a normal tab on
   * a double-click (docs/architecture/workbench.md, "Tabs").
   */
  onOpenFile?: (id: string, preview: boolean) => void
  /** Tells the id and the kind of each row that the user selects. */
  onSelect?: (id: string, kind: TreeNode['kind']) => void
  /**
   * The actions of the menu of a row, which shows each one that is there:
   * on a right click, Shift+F10, or the Menu key.
   */
  actions?: RowActions
  /** The id of a row to select and focus as soon as it shows. */
  reveal?: string
  /** Tells that the row of `reveal` took the focus. */
  onRevealed?: () => void
}

/** The actions of the menu of a row of the Explorer. */
export interface RowActions {
  newFile?: (place: RowPlace) => void
  newFolder?: (place: RowPlace) => void
  cutId?: string
  cut?: (place: RowPlace) => void
  cancel?: () => void
  copyPath?: (place: RowPlace, relative: boolean) => void
  findInFolder?: (place: RowPlace) => void
  canPaste?: (place: RowPlace) => boolean
  copy?: (place: RowPlace) => void
  paste?: (place: RowPlace) => void
  move?: (from: RowPlace, to: RowPlace) => void
  rename?: (place: RowPlace) => void
  trash?: (place: RowPlace) => void
  openInApp?: (place: RowPlace) => void
  /** Opens a file with the app that the user picks in the chooser. */
  openWith?: (place: RowPlace) => FileLinkItem
  reveal?: (place: RowPlace) => void
  /** Opens a worktree or a folder in the external terminal. */
  openInTerminal?: (place: RowPlace) => void
  /** Takes the repository of a row away from the workspace, by its node id. */
  removeRepository?: (id: string) => void
}

/**
 * The tree of the Explorer view: repositories, their worktrees, and the
 * folders and files of each worktree. It follows the WAI-ARIA tree pattern:
 * one tab stop, the arrow keys move and open, Home and End jump, and the local keys
 * act on the focused row.
 */
export function ExplorerTree({
  label,
  platform,
  nodes,
  expanded,
  onExpandedChange,
  onOpenFile,
  onSelect,
  actions = {},
  reveal,
  onRevealed,
}: ExplorerTreeProps) {
  /** The place of the row of the open menu, and the id of that row. */
  // The row of the menu, with its place; a repository row has no place.
  const [menu, setMenu] = useState<{ id: string; place?: RowPlace }>()
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [focusedId, setFocusedId] = useState<string | undefined>()
  const items = useRef(new Map<string, HTMLLIElement>())
  // The item that has the focus, until the focus leaves the tree.
  const focusedItem = useRef<HTMLElement | null>(null)

  const rows = useMemo(() => visibleRows(nodes, expanded), [nodes, expanded])
  /** Selects the row that the user chose. */
  function select(id: string) {
    setSelectedId(id)
    const node = rows.find((row) => row.node.id === id)?.node
    if (node) onSelect?.(id, node.kind)
  }

  // When an update takes away the focused row, the focus and the selection
  // move to the nearest row that is left.
  const [previousRows, setPreviousRows] = useState(rows)
  if (rows !== previousRows) {
    setPreviousRows(rows)
    const visible = new Set(rows.map((row) => row.node.id))
    if (focusedId && !visible.has(focusedId)) {
      const survivor = survivingRow(previousRows, rows, focusedId)
      setFocusedId(survivor)
      if (selectedId === focusedId) setSelectedId(survivor)
    } else if (selectedId && !visible.has(selectedId)) {
      setSelectedId(undefined)
    }
  }
  const activeId =
    focusedId && rows.some((row) => row.node.id === focusedId)
      ? focusedId
      : rows[0]?.node.id
  // A large folder can have thousands of rows: only the rows near the scroll
  // area render, and the tab stop of the tree always does.
  const {
    ref: list,
    items: shown,
    focus: focusRow,
  } = useVirtualRows({
    ids: rows.map((row) => row.node.id),
    kindOf: () => 'row',
    // A row is as high as a target (WCAG 2.2 SC 2.5.8).
    fallback: 24,
    keep: rows.findIndex((row) => row.node.id === activeId),
  })

  // The removed item took the focus with it, so give the focus to its survivor.
  useEffect(() => {
    const item = focusedItem.current
    if (!item || item.isConnected || !activeId) return
    if (document.activeElement && document.activeElement !== document.body)
      return
    items.current.get(activeId)?.focus()
  }, [rows, activeId])

  // A row to reveal shows after the reads of the folders above it. It
  // becomes the selected row with the tab stop, which the list keeps
  // rendered, and then takes the focus.
  const [revealedRow, setRevealedRow] = useState<string>()
  if (
    reveal !== revealedRow &&
    (!reveal || rows.some((row) => row.node.id === reveal))
  ) {
    setRevealedRow(reveal)
    if (reveal) {
      setFocusedId(reveal)
      setSelectedId(reveal)
    }
  }
  useEffect(() => {
    if (!revealedRow) return
    items.current.get(revealedRow)?.focus()
    onRevealed?.()
  }, [revealedRow, onRevealed])

  function toggle(id: string, open?: boolean) {
    const next = new Set(expanded)
    if (open ?? !next.has(id)) next.add(id)
    else next.delete(id)
    onExpandedChange(next)
  }

  function focus(id: string) {
    setFocusedId(id)
    select(id)
    focusRow(id)
  }

  function activate(node: TreeNode) {
    if (node.kind === 'file') onOpenFile?.(node.id, true)
    else if (node.expandable) toggle(node.id)
  }

  const drag = useRef<
    | { from: RowPlace; id: number; x: number; y: number; active: boolean }
    | undefined
  >(undefined)
  const [hover, highlight] = useState<string>()
  function destination(event: React.PointerEvent) {
    const id = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[role=treeitem]')?.dataset.nodeId
    const row = rows.find((item) => item.node.id === id)
    const to = row && placeOf(row.node)
    const start = drag.current
    if (row && start && to && canTransfer(start.from, to, true))
      return { id, to }
  }
  // The native Edit menu of macOS can send a clipboard event to the row
  // instead of a keydown. Both routes use the same checks and never read
  // the system clipboard.
  function transfer(place: RowPlace | undefined, operation: string) {
    if (!place) return false
    if (operation === 'cut' && place.path && actions.cut) actions.cut(place)
    else if (operation === 'copy' && place.path && actions.copy)
      actions.copy(place)
    else if (
      operation === 'paste' &&
      actions.canPaste?.(place) &&
      actions.paste
    )
      actions.paste(place)
    else return false
    return true
  }
  function onClipboard(event: React.ClipboardEvent) {
    const item = event.target
    if (
      event.defaultPrevented ||
      !(item instanceof HTMLElement) ||
      !item.matches('[role=treeitem]') ||
      item !== document.activeElement
    )
      return
    const row = rows.find(({ node }) => node.id === item.dataset.nodeId)
    if (row && transfer(placeOf(row.node), event.type)) event.preventDefault()
  }
  function onKeyDown(event: React.KeyboardEvent) {
    const item = event.target
    if (!(item instanceof HTMLElement) || !item.matches('[role=treeitem]'))
      return
    const index = rows.findIndex((row) => row.node.id === item.dataset.nodeId)
    const row = rows[index]
    if (!row) return
    const { node } = row
    const place = placeOf(node)
    const mac = platform === 'macos'
    const mod = mac
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey
    if (
      mod &&
      !event.altKey &&
      !event.shiftKey &&
      commandKey(event.nativeEvent)
    ) {
      if (mac && event.key === 'ArrowDown') {
        select(node.id)
        activate(node)
      } else if (
        mac &&
        place?.path &&
        event.key === 'Backspace' &&
        actions.trash
      ) {
        actions.trash(place)
      } else {
        const key = shortcutKey(event.nativeEvent, platform)
        const operation = key && { x: 'cut', c: 'copy', v: 'paste' }[key]
        if (!operation || !transfer(place, operation)) return
      }
      event.preventDefault()
      return
    }
    if (!localKey(event.nativeEvent, event.key === 'F10')) return
    if (event.key === 'Escape' && (drag.current || actions.cancel)) {
      drag.current = undefined
      highlight(undefined)
      actions.cancel?.()
      event.preventDefault()
      return
    }
    if (place?.path) {
      const action =
        event.key === (mac ? 'Enter' : 'F2')
          ? actions.rename
          : !mac && event.key === 'Delete'
            ? actions.trash
            : undefined
      if (action) {
        event.preventDefault()
        action(place)
        return
      }
    }
    const hasChildren = node.expandable
    const isOpen = hasChildren && expanded.has(node.id)
    let handled = true
    switch (event.key) {
      case 'ArrowDown':
        if (rows[index + 1]) focus(rows[index + 1].node.id)
        break
      case 'ArrowUp':
        if (rows[index - 1]) focus(rows[index - 1].node.id)
        break
      case 'ArrowRight':
        if (hasChildren && !isOpen) toggle(node.id, true)
        else if (isOpen && node.children?.[0]) focus(node.children[0].id)
        break
      case 'ArrowLeft':
        if (isOpen) toggle(node.id, false)
        else if (row.parentId) focus(row.parentId)
        break
      case 'Home':
        focus(rows[0].node.id)
        break
      case 'End':
        focus(rows[rows.length - 1].node.id)
        break
      case 'Enter':
        select(node.id)
        activate(node)
        break
      case ' ':
        select(node.id)
        break
      case 'ContextMenu':
      case 'F10': {
        if (event.key === 'F10' && !event.shiftKey) {
          handled = false
          break
        }
        // WebKit sends no contextmenu event for these keys: open the menu
        // at the row, as a right click there would.
        const item = items.current.get(node.id)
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
        handled = false
    }
    if (handled) event.preventDefault()
  }

  // The rows are one flat list; aria-level, aria-setsize, and aria-posinset
  // tell the hierarchy. So each item takes its name from its own row only.
  const place = menu?.place
  const canMake = place && (actions.newFile || actions.newFolder)
  const canChange =
    place && place.kind !== 'worktree' && (actions.rename || actions.trash)
  const canOpen =
    place &&
    (place.kind === 'file' ? actions.openInApp : actions.openInTerminal)
  const canReveal = place && actions.reveal
  const tree = (
    <ul
      ref={list}
      role="tree"
      aria-label={label}
      onKeyDown={onKeyDown}
      onCut={onClipboard}
      onCopy={onClipboard}
      onPaste={onClipboard}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start || event.pointerId !== start.id || !(event.buttons & 1))
          return
        if (
          !start.active &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6
        ) {
          event.currentTarget.setPointerCapture(event.pointerId)
          start.active = true
        }
        if (start.active) highlight(destination(event)?.id)
      }}
      onPointerUp={(event) => {
        const start = drag.current
        const end = destination(event)
        drag.current = undefined
        highlight(undefined)
        if (
          start?.active &&
          end &&
          event.pointerId === start.id &&
          event.button === 0
        )
          actions.move?.(start.from, end.to)
      }}
      onLostPointerCapture={() => {
        drag.current = undefined
        highlight(undefined)
      }}
      onPointerCancel={() => {
        drag.current = undefined
        highlight(undefined)
      }}
      className="py-1 select-none"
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
        const { node, level, position, siblings } = rows[item.index]!
        // An empty folder has nothing to open, so it has no expanded state.
        const hasChildren = node.expandable
        const isOpen = hasChildren && expanded.has(node.id)
        return (
          <li
            key={node.id}
            data-row-id={node.id}
            ref={(element) => {
              if (element) items.current.set(node.id, element)
              else items.current.delete(node.id)
            }}
            role="treeitem"
            onPointerDown={(event) => {
              drag.current = undefined
              const from = placeOf(node)
              if (
                actions.move &&
                from?.path &&
                event.isPrimary &&
                event.pointerType === 'mouse' &&
                event.button === 0 &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey
              ) {
                drag.current = {
                  from,
                  id: event.pointerId,
                  x: event.clientX,
                  y: event.clientY,
                  active: false,
                }
              }
            }}
            data-node-id={node.id}
            data-node-kind={node.kind}
            aria-level={level}
            aria-setsize={siblings}
            aria-posinset={position}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-selected={node.id === selectedId}
            tabIndex={node.id === activeId ? 0 : -1}
            onFocus={(event) => {
              focusedItem.current = event.currentTarget
              setFocusedId(node.id)
            }}
            onBlur={(event) => {
              // A removed item also loses the focus; only an item that is
              // still there lost it to the user.
              const item = event.currentTarget
              queueMicrotask(() => {
                if (item.isConnected && focusedItem.current === item)
                  focusedItem.current = null
              })
            }}
            className={cn(
              'outline-none',
              hover === node.id && 'bg-hover ring-1 ring-ring ring-inset',
            )}
          >
            <Row
              node={node}
              cut={node.id === actions.cutId}
              level={level}
              isOpen={isOpen}
              hasChildren={hasChildren}
              onClick={() => {
                focus(node.id)
                activate(node)
              }}
              onDoubleClick={() => {
                if (node.kind === 'file') onOpenFile?.(node.id, false)
              }}
            />
          </li>
        )
      })}
    </ul>
  )
  if (
    !actions.newFile &&
    !actions.newFolder &&
    !actions.copyPath &&
    !actions.findInFolder &&
    !actions.cut &&
    !actions.copy &&
    !actions.rename &&
    !actions.trash &&
    !actions.openInApp &&
    !actions.reveal &&
    !actions.openInTerminal &&
    !actions.removeRepository
  )
    return tree

  return (
    <ContextMenu>
      <ContextMenuTrigger
        // The menu is about the row under the pointer, or the row with the
        // focus for the keys; a row with no action opens no menu.
        onContextMenuCapture={(event) => {
          const item = (event.target as Element).closest<HTMLElement>(
            '[role="treeitem"]',
          )
          const node = rows.find(
            (row) => row.node.id === item?.dataset.nodeId,
          )?.node
          const found = node && placeOf(node)
          const repository =
            node?.kind === 'repository' && actions.removeRepository
          if (!node || (!found && !repository)) {
            event.stopPropagation()
            event.preventDefault()
            return
          }
          focus(node.id)
          setMenu({ id: node.id, place: found })
        }}
      >
        {tree}
      </ContextMenuTrigger>
      <ContextMenuContent
        // The focus goes back to the row of the menu, or to the row in its
        // place when the action took it away.
        finalFocus={() =>
          (menu && items.current.get(menu.id)) ??
          (activeId ? items.current.get(activeId) : undefined) ??
          null
        }
      >
        {canMake && actions.newFile && (
          <ContextMenuItem onClick={() => actions.newFile?.(place)}>
            New file…
          </ContextMenuItem>
        )}
        {canMake && actions.newFolder && (
          <ContextMenuItem onClick={() => actions.newFolder?.(place)}>
            New folder…
          </ContextMenuItem>
        )}
        {canMake && canChange && <ContextMenuSeparator />}
        {place?.path && actions.cut && (
          <ContextMenuItem onClick={() => actions.cut?.(place)}>
            Cut
          </ContextMenuItem>
        )}
        {place && place.path && actions.copy && (
          <ContextMenuItem onClick={() => actions.copy?.(place)}>
            Copy
          </ContextMenuItem>
        )}
        {place && actions.paste && actions.canPaste?.(place) && (
          <ContextMenuItem onClick={() => actions.paste?.(place)}>
            Paste…
          </ContextMenuItem>
        )}
        {place && actions.copyPath && (
          <ContextMenuItem onClick={() => actions.copyPath?.(place, false)}>
            Copy path
          </ContextMenuItem>
        )}
        {place?.path && actions.copyPath && (
          <ContextMenuItem onClick={() => actions.copyPath?.(place, true)}>
            Copy relative path
          </ContextMenuItem>
        )}
        {place && place.kind !== 'file' && actions.findInFolder && (
          <ContextMenuItem onClick={() => actions.findInFolder?.(place)}>
            Find in folder…
          </ContextMenuItem>
        )}
        {canChange && actions.rename && (
          <ContextMenuItem onClick={() => actions.rename?.(place)}>
            Rename…
          </ContextMenuItem>
        )}
        {canChange && actions.trash && (
          <ContextMenuItem onClick={() => actions.trash?.(place)}>
            Move to trash
          </ContextMenuItem>
        )}
        {(canOpen || canReveal) && (canMake || canChange) && (
          <ContextMenuSeparator />
        )}
        {canOpen && place && (
          <ContextMenuItem onClick={() => canOpen(place)}>
            {place.kind === 'file'
              ? 'Open in default app'
              : 'Open in external terminal'}
          </ContextMenuItem>
        )}
        {place?.kind === 'file' && actions.openWith && (
          <FileMenuItem item={actions.openWith(place)} />
        )}
        {canReveal && place && (
          <ContextMenuItem onClick={() => canReveal(place)}>
            {revealName(platform)}
          </ContextMenuItem>
        )}
        {menu && !place && actions.removeRepository && (
          <ContextMenuItem onClick={() => actions.removeRepository?.(menu.id)}>
            Remove from workspace
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

const kindIcons: Record<Exclude<TreeNode['kind'], 'file'>, LucideIcon> = {
  repository: FolderGit2,
  worktree: GitBranch,
  folder: Folder,
}

interface RowProps {
  cut: boolean
  node: TreeNode
  level: number
  isOpen: boolean
  hasChildren: boolean
  onClick: () => void
  onDoubleClick: () => void
}

function Row({
  cut,
  node,
  level,
  isOpen,
  hasChildren,
  onClick,
  onDoubleClick,
}: RowProps) {
  // A cut entry keeps the scissors; a file shows the icon of its type.
  const Icon = cut
    ? Scissors
    : node.kind === 'file'
      ? undefined
      : node.kind === 'folder' && isOpen
        ? FolderOpen
        : kindIcons[node.kind]
  const tint = node.status ? gitStatusTint[node.status] : undefined
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      style={{ '--level': level } as React.CSSProperties}
      className={cn(
        'flex h-row items-center gap-1.5 pr-2 text-ui',
        'tree-inset',
        'hover:bg-hover',
        // The row shows the state of its tree item: selected, and focused.
        '[[aria-selected=true]>&]:bg-selection',
        '[li:focus-visible>&]:ring-1 [li:focus-visible>&]:ring-ring [li:focus-visible>&]:ring-inset',
      )}
    >
      <ChevronRight
        aria-hidden
        strokeWidth={1.75}
        className={cn(
          'size-icon-sm shrink-0 text-subtle-foreground',
          !hasChildren && 'invisible',
          isOpen && 'rotate-90',
        )}
      />
      {Icon ? (
        <Icon
          aria-hidden
          strokeWidth={1.75}
          className={cn(
            'size-icon shrink-0 text-subtle-foreground',
            cut && 'opacity-55',
          )}
        />
      ) : (
        <FileTypeIcon
          name={node.label}
          strokeWidth={1.75}
          className="size-icon"
        />
      )}
      {/* The label keeps its full width while the row has space, and the
          path gives up its width first. A shrink of less than a pixel would
          already cut the label, so the label does not shrink at all. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span
          className={cn(
            'max-w-full shrink-0 truncate',
            tint ?? 'text-foreground',
            node.kind === 'repository' && 'font-semibold',
            node.current && 'font-medium',
            node.status === 'ignored' && 'italic',
          )}
        >
          {node.label}
        </span>
        {cut && <span className="sr-only">, cut</span>}
        {node.current && <span className="sr-only">, current worktree</span>}
        {node.detail && (
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {node.detail}
          </span>
        )}
      </span>
      {node.status && (
        <>
          <GitStatusMark status={node.status} className={tint} />
          <span className="sr-only">
            , {gitStatusLabel(node.status, node.kind !== 'file')}
          </span>
        </>
      )}
    </div>
  )
}
