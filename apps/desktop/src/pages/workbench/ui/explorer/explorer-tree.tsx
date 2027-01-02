import { shortcutKey } from '../../model/shortcuts'
import type { RemoteTransfers } from '../../model/remote-transfers'
import { commandKey, localKey } from '../../model/command-input'
import { clickOpen, openRowMenu, type RowOpen } from '../../model/row-open'
import {
  ChevronRight,
  Eye,
  EyeOff,
  Scissors,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  House,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { FileTypeIcon } from '@/shared/file-icon'
import { GitStatusMark, gitStatusLabel, gitStatusTint } from '@/shared/git'
import {
  cn,
  type Platform,
  primaryModifier,
  useVirtualRows,
} from '@/shared/lib'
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
  entryNodeId,
  folderOf,
  placeOf,
  revealName,
  visibleRows,
  type RowPlace,
  type TreeNode,
} from '../../model/explorer'
import {
  orderedSelectedPlaces,
  reconcileSelection,
  selectAll,
  selectClick,
  selectContextMenu,
  selectMove,
  selectRange,
  selectToggle,
  topmostSelectedPlaces,
  type ExplorerSelectionState,
} from '../../model/explorer-selection'
import type { GroupZone } from '../../model/explorer-drag'
import { useExplorerDrag } from './use-explorer-drag'
import type { RowOrder } from '../../model/explorer-order'

export interface ExplorerTreeProps {
  platform: Platform
  /** The accessible name of the tree. */
  label: string
  nodes: TreeNode[]
  /** The ids of the open nodes. */
  expanded: ReadonlySet<string>
  /** Gives the ids of the open nodes after the user opens or closes one. */
  onExpandedChange: (expanded: ReadonlySet<string>) => void
  /**
   * Opens a file in the way of a row of a side bar view (`RowOpen`): a plain
   * click opens a preview, Alt+click (Option+click on macOS) and Open to the
   * side open it to the side, and Open and a double-click keep the file.
   */
  onOpenFile?: (id: string, open: RowOpen) => void
  /**
   * Open to the side for several files: the first file opens to the side,
   * and the others open in its group.
   */
  onOpenToSide?: (ids: string[]) => void
  /** Tells the id and the kind of each row that the user selects. */
  onSelect?: (id: string, kind: TreeNode['kind']) => void
  /**
   * The actions of the menu of a row, which shows each one that is there:
   * on a right click, Shift+F10, or the Menu key.
   */
  actions?: RowActions
  /**
   * Opens files that the user drags from the tree to an editor group, in the
   * group of `group` or in a new group at `zone` (`useExplorerDrag`).
   */
  onOpenFiles?: (files: RowPlace[], group: Element, zone: GroupZone) => void
  /** Tells why a drop of entries on a terminal pastes nothing. */
  onDropRefused?: (message: string) => void
  /** The id of a row to select and focus as soon as it shows. */
  reveal?: string
  /** Tells that the row of `reveal` took the focus. */
  onRevealed?: () => void
}

/** The actions of the menu of a row of the Explorer. */
export interface RowActions {
  order?: ReadonlyMap<string, RowOrder>
  visibility?: (node: TreeNode) => void
  remoteTransfers?: RemoteTransfers
  newFile?: (place: RowPlace) => void
  newFolder?: (place: RowPlace) => void
  cutIds?: ReadonlySet<string>
  cut?: (places: RowPlace[]) => void
  cancel?: () => void
  copyPath?: (places: RowPlace[], relative: boolean) => void
  findInFolder?: (place: RowPlace) => void
  canPaste?: (place: RowPlace) => boolean
  copy?: (places: RowPlace[]) => void
  paste?: (place: RowPlace) => void
  /** Moves or copies entries into a folder, by the rule of a paste. */
  transfer?: (kind: 'copy' | 'move', items: RowPlace[], place: RowPlace) => void
  rename?: (place: RowPlace) => void
  trash?: (places: RowPlace[]) => void
  openInApp?: (place: RowPlace) => void
  /** Opens a file with the app that the user picks in the chooser. */
  openWith?: (place: RowPlace) => FileLinkItem
  reveal?: (place: RowPlace) => void
  /** Opens a worktree or a folder in the external terminal. */
  openInTerminal?: (place: RowPlace) => void
  /** Takes the repository of a row away from the workspace, by its node id. */
  removeRepository?: (id: string) => void
}

function visibilityName(node: TreeNode) {
  if (node.kind === 'worktree')
    return node.hidden ? 'Show in Explorer' : 'Hide from Explorer'
  if (node.hiddenCount)
    return node.showingHidden
      ? 'Hide hidden worktrees'
      : 'Show hidden worktrees'
}

function visibilityHint(node: TreeNode, action: string) {
  const count = node.hiddenCount
  return count
    ? `${action} · ${count} hidden worktree${count === 1 ? '' : 's'}`
    : `${action} · ${node.label}`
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
  onOpenToSide,
  onSelect,
  actions = {},
  onOpenFiles,
  onDropRefused,
  reveal,
  onRevealed,
}: ExplorerTreeProps) {
  const descriptions = useId()
  const [menuId, setMenuId] = useState<string>()
  const afterHide = useRef<string | undefined>(undefined)
  const [selection, setSelection] = useState<ExplorerSelectionState>(() => ({
    selectedIds: new Set(),
  }))
  const { selectedIds, focusedId } = selection
  const items = useRef(new Map<string, HTMLLIElement>())
  // The item that has the focus, until the focus leaves the tree.
  const focusedItem = useRef<HTMLElement | null>(null)

  const rows = useMemo(() => visibleRows(nodes, expanded), [nodes, expanded])
  const [previousRows, setPreviousRows] = useState(rows)
  if (rows !== previousRows) {
    setPreviousRows(rows)
    setSelection(reconcileSelection(selection, previousRows, rows))
  }
  const activeId = focusedId ?? rows[0]?.node.id
  const places = useMemo(
    () => orderedSelectedPlaces(rows, selectedIds),
    [rows, selectedIds],
  )
  const entries = useMemo(
    () => topmostSelectedPlaces(rows, selectedIds),
    [rows, selectedIds],
  )
  const mac = platform === 'macos'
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
    if (reveal) setSelection(selectClick(reveal))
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

  function apply(next: ExplorerSelectionState) {
    setSelection(next)
    const id = next.focusedId
    if (!id) return
    const node = rows.find((row) => row.node.id === id)?.node
    if (node) onSelect?.(id, node.kind)
    focusRow(id)
  }

  function click(node: TreeNode, event: React.MouseEvent) {
    if (mac && event.ctrlKey) return
    const mod = primaryModifier(event, mac)
    if (event.shiftKey) apply(selectRange(selection, rows, node.id, mod))
    else if (mod) apply(selectToggle(selection, node.id))
    else {
      apply(selectClick(node.id))
      if (node.kind !== 'file') {
        if (node.expandable) toggle(node.id)
        return
      }
      const way = clickOpen(event)
      if (way) onOpenFile?.(node.id, way)
    }
  }

  const files = places.filter(({ kind }) => kind === 'file')
  function open(node: TreeNode) {
    // Toggling a row off leaves the focus there. Open the files still selected.
    if (selectedIds.size > 1 || files.length) {
      for (const file of files)
        onOpenFile?.(entryNodeId(file.worktree, file.path), 'keep')
      return
    }
    if (selectedIds.size && !selectedIds.has(node.id)) return
    apply(selectClick(node.id))
    if (node.kind === 'file') onOpenFile?.(node.id, 'keep')
    else if (node.expandable) toggle(node.id)
  }
  function openToSide() {
    onOpenToSide?.(files.map((file) => entryNodeId(file.worktree, file.path)))
  }

  const drag = useExplorerDrag({
    platform,
    order: actions.order,
    nodeOf: (id) => rows.find((row) => row.node.id === id)?.node,
    placeOf,
    // A drag of a selected entry takes the selection, as in VS Code.
    itemsOf: (node) => {
      const place = placeOf(node)
      if (!place) return []
      return place.path && selectedIds.has(node.id) && entries.length
        ? entries
        : [place]
    },
    closed: (node) => node.expandable && !expanded.has(node.id),
    expand: (id) => toggle(id, true),
    transfer: actions.transfer,
    refuse: onDropRefused,
    openFiles: onOpenFiles,
  })
  // The native Edit menu of macOS can send a clipboard event to the row
  // instead of a keydown. Both routes use the same checks and never read
  // the system clipboard.
  // Tabbing into a new tree can focus an entry before the first selection.
  // A toggle that explicitly clears the selection must leave no batch.
  function sources(place: RowPlace | undefined) {
    return !selectedIds.size && !selection.anchorId && place?.path
      ? [place]
      : entries
  }
  function transfer(place: RowPlace | undefined, operation: string) {
    const from = sources(place)
    if (operation === 'cut' && from.length && actions.cut) actions.cut(from)
    else if (operation === 'copy' && from.length && actions.copy)
      actions.copy(from)
    // A keyboard paste can report why the destination is unavailable.
    else if (operation === 'paste' && place && actions.paste)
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
    const from = sources(place)
    const mod = primaryModifier(event, mac, true)
    if (
      mod &&
      !event.altKey &&
      !event.shiftKey &&
      commandKey(event.nativeEvent)
    ) {
      const key = shortcutKey(event.nativeEvent, platform)
      if (key === 'a') apply(selectAll(selection, rows))
      else if (event.key === ' ') apply(selectToggle(selection, node.id))
      else if (mac && event.key === 'ArrowDown') open(node)
      else if (mac && from.length && event.key === 'Backspace' && actions.trash)
        actions.trash(from)
      else {
        const operation = key && { x: 'cut', c: 'copy', v: 'paste' }[key]
        if (!operation || !transfer(place, operation)) return
      }
      event.preventDefault()
      return
    }
    const extend =
      event.shiftKey &&
      ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
    if (!localKey(event.nativeEvent, extend || event.key === 'F10')) return
    if (event.key === 'Escape') {
      // The menu owns Escape from the moment it opens, even before
      // the next frame moves the focus from the row to the menu.
      if (item.closest('[data-slot="context-menu-trigger"][data-popup-open]'))
        return
      if (actions.cancel) actions.cancel()
      else if (selectedIds.size > 1) apply(selectClick(node.id))
      else return
      event.preventDefault()
      return
    }
    if (place?.path && event.key === (mac ? 'Enter' : 'F2') && actions.rename) {
      event.preventDefault()
      actions.rename(place)
      return
    }
    if (!mac && event.key === 'Delete' && from.length && actions.trash) {
      event.preventDefault()
      actions.trash(from)
      return
    }
    const focus = (id: string) => apply(selectMove(selection, rows, id, extend))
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
        open(node)
        break
      case ' ':
        apply(selectClick(node.id))
        break
      case 'ContextMenu':
      case 'F10': {
        if (event.key === 'F10' && !event.shiftKey) {
          handled = false
          break
        }
        const item = items.current.get(node.id)
        if (item) openRowMenu(item)
        break
      }
      default:
        handled = false
    }
    if (handled) event.preventDefault()
  }

  // The rows are one flat list; aria-level, aria-setsize, and aria-posinset
  // tell the hierarchy. So each item takes its name from its own row only.
  const menu = rows.find(({ node }) => node.id === menuId)?.node
  const target = menu && placeOf(menu)
  const multiple = selectedIds.size > 1
  const visibility =
    !multiple && menu && actions.visibility && visibilityName(menu)
  const order = !multiple && menu ? actions.order?.get(menu.id) : undefined
  const place = multiple ? undefined : target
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
      aria-multiselectable
      onKeyDown={onKeyDown}
      onCut={onClipboard}
      onCopy={onClipboard}
      onPaste={onClipboard}
      {...drag.listProps}
      className="py-1 select-none"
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
        const { node, level, position, siblings } = rows[item.index]!
        // An empty folder has nothing to open, so it has no expanded state.
        const hasChildren = node.expandable
        const isOpen = hasChildren && expanded.has(node.id)
        const eye = actions.visibility && visibilityName(node)
        const hint = eye && visibilityHint(node, eye)
        return (
          <li
            key={node.id}
            data-row-id={node.id}
            ref={(element) => {
              if (element) items.current.set(node.id, element)
              else items.current.delete(node.id)
            }}
            role="treeitem"
            onPointerDown={(event) => drag.press(node, event)}
            data-node-id={node.id}
            data-node-kind={node.kind}
            data-hidden-worktree={node.hidden || undefined}
            aria-describedby={
              hint ? `${descriptions}-${item.index}` : undefined
            }
            aria-level={level}
            aria-setsize={siblings}
            aria-posinset={position}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-selected={selectedIds.has(node.id)}
            tabIndex={node.id === activeId ? 0 : -1}
            onMouseDown={(event) => {
              // Let the modified click use the previous selection and anchor
              // before moving the focus to this row.
              if (
                event.button === 0 &&
                (event.shiftKey || primaryModifier(event, mac))
              )
                event.preventDefault()
            }}
            onFocus={(event) => {
              focusedItem.current = event.currentTarget
              setSelection((current) => {
                // A toggle already moved the focus, even if it deselected
                // this row. A direct focus change moves a single selection.
                if (current.focusedId === node.id) return current
                if (current.selectedIds.size === 1) return selectClick(node.id)
                return { ...current, focusedId: node.id }
              })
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
            className="group/row outline-none"
          >
            <Row
              node={node}
              hint={hint}
              onVisibility={actions.visibility}
              cut={!!actions.cutIds?.has(node.id)}
              level={level}
              isOpen={isOpen}
              hasChildren={hasChildren}
              onClick={(event) => click(node, event)}
              onDoubleClick={(event) => {
                // The first click of Alt+click opened the file to the side.
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                if (node.kind === 'file') onOpenFile?.(node.id, 'keep')
              }}
            />
            {hint && (
              <span hidden id={`${descriptions}-${item.index}`}>
                {hint}
              </span>
            )}
          </li>
        )
      })}
      {drag.layer}
    </ul>
  )
  if (
    !actions.remoteTransfers &&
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
    !actions.removeRepository &&
    !actions.visibility &&
    !actions.order?.size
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
          // Even a row without a menu takes the selection. Otherwise the next
          // Delete can target the files selected before the right click.
          if (node) apply(selectContextMenu(selection, node.id))
          const available =
            node &&
            (multiple && selectedIds.has(node.id)
              ? places.length > 0
              : placeOf(node) ||
                (actions.visibility && visibilityName(node)) ||
                actions.order?.has(node.id) ||
                (node.kind === 'repository' && actions.removeRepository))
          if (!node || !available) {
            event.stopPropagation()
            event.preventDefault()
            return
          }
          afterHide.current = undefined
          setMenuId(node.id)
        }}
      >
        {tree}
      </ContextMenuTrigger>
      <ContextMenuContent
        // The focus goes back to the row of the menu, or to the row in its
        // place when the action took it away.
        finalFocus={() =>
          (afterHide.current
            ? items.current.get(afterHide.current)
            : undefined) ??
          (menu && items.current.get(menu.id)) ??
          (activeId ? items.current.get(activeId) : undefined) ??
          null
        }
      >
        {menu && !!files.length && onOpenFile && (
          <>
            <ContextMenuItem onClick={() => open(menu)}>Open</ContextMenuItem>
            {onOpenToSide && (
              <ContextMenuItem onClick={openToSide}>
                Open to the side
              </ContextMenuItem>
            )}
          </>
        )}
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
        {!!entries.length && actions.cut && (
          <ContextMenuItem onClick={() => actions.cut?.(entries)}>
            Cut
          </ContextMenuItem>
        )}
        {!!entries.length && actions.copy && (
          <ContextMenuItem onClick={() => actions.copy?.(entries)}>
            Copy
          </ContextMenuItem>
        )}
        {target && actions.paste && actions.canPaste?.(target) && (
          <ContextMenuItem onClick={() => actions.paste?.(target)}>
            Paste
          </ContextMenuItem>
        )}
        {!!places.length && actions.copyPath && (
          <ContextMenuItem onClick={() => actions.copyPath?.(places, false)}>
            Copy path
          </ContextMenuItem>
        )}
        {!!entries.length && actions.copyPath && (
          <ContextMenuItem onClick={() => actions.copyPath?.(places, true)}>
            Copy relative path
          </ContextMenuItem>
        )}
        {actions.remoteTransfers && target && (
          <TransferItems
            transfers={actions.remoteTransfers}
            entries={entries}
            target={target}
          />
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
        {!!entries.length && actions.trash && (
          <ContextMenuItem onClick={() => actions.trash?.(entries)}>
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
        {(visibility || order) && place && <ContextMenuSeparator />}
        {menu && visibility && (
          <ContextMenuItem
            onClick={() => {
              if (menu.kind === 'worktree' && !menu.hidden) {
                const at = rows.findIndex(({ node }) => node.id === menu.id)
                const parent = rows[at]?.parentId
                const next = rows
                  .slice(at + 1)
                  .find((row) => row.parentId === parent && !row.node.hidden)
                const id = next?.node.id ?? parent
                if (id) {
                  afterHide.current = id
                  apply(selectClick(id))
                }
              }
              actions.visibility?.(menu)
            }}
          >
            {visibility}
          </ContextMenuItem>
        )}
        {order?.previous && (
          <ContextMenuItem
            onClick={() => order.place(order.previous!, 'before')}
          >
            Move up
          </ContextMenuItem>
        )}
        {order?.next && (
          <ContextMenuItem onClick={() => order.place(order.next!, 'after')}>
            Move down
          </ContextMenuItem>
        )}
        {menu?.kind === 'repository' &&
          !multiple &&
          actions.removeRepository && (
            <ContextMenuItem
              onClick={() => actions.removeRepository?.(menu.id)}
            >
              Remove from workspace
            </ContextMenuItem>
          )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function TransferItems({
  transfers,
  entries,
  target,
}: {
  transfers: RemoteTransfers
  entries: RowPlace[]
  target: RowPlace
}) {
  const { uploadReason, downloadReason, run } = transfers
  const uploadId = useId()
  const downloadId = useId()
  const destination = { worktree: target.worktree, path: folderOf(target) }
  const same = uploadReason && uploadReason === downloadReason
  return (
    <>
      <ContextMenuSeparator />
      {!!entries.length && (
        <>
          <ContextMenuItem
            disabled={!!downloadReason}
            aria-describedby={
              downloadReason ? (same ? uploadId : downloadId) : undefined
            }
            onClick={() =>
              run({
                kind: 'download',
                singleFile: entries.length === 1 && entries[0]?.kind === 'file',
                entries: entries.map(({ worktree, path }) => ({
                  worktree,
                  path,
                })),
              })
            }
          >
            Download…
          </ContextMenuItem>
          {downloadReason && !same && (
            <p
              id={downloadId}
              className="max-w-60 px-2 py-1 text-xs text-muted-foreground"
            >
              {downloadReason}
            </p>
          )}
        </>
      )}
      <ContextMenuItem
        disabled={!!uploadReason}
        aria-describedby={uploadReason ? uploadId : undefined}
        onClick={() => run({ kind: 'uploadFiles', destination })}
      >
        Upload files…
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!!uploadReason}
        aria-describedby={uploadReason ? uploadId : undefined}
        onClick={() => run({ kind: 'uploadFolder', destination })}
      >
        Upload folder…
      </ContextMenuItem>
      {uploadReason && (
        <p
          id={uploadId}
          className="max-w-60 px-2 py-1 text-xs text-muted-foreground"
        >
          {uploadReason}
        </p>
      )}
      <ContextMenuSeparator />
    </>
  )
}

const kindIcons: Record<Exclude<TreeNode['kind'], 'file'>, LucideIcon> = {
  repository: FolderGit2,
  worktree: GitBranch,
  folder: Folder,
}

const checkoutNames = { main: 'Main worktree', linked: 'Linked worktree' }

interface RowProps {
  hint?: string
  onVisibility?: RowActions['visibility']
  cut: boolean
  node: TreeNode
  level: number
  isOpen: boolean
  hasChildren: boolean
  onClick: (event: React.MouseEvent) => void
  onDoubleClick: (event: React.MouseEvent) => void
}

function Row({
  hint,
  onVisibility,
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
        : node.checkout === 'main'
          ? House
          : kindIcons[node.kind]
  const tint = node.hidden
    ? 'text-muted-foreground'
    : node.status
      ? gitStatusTint[node.status]
      : undefined
  const EyeIcon = node.hidden || node.hiddenCount ? EyeOff : Eye
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The tree takes the keys of its rows, and the row takes the pointer.
    <div
      title={
        node.checkout && `${checkoutNames[node.checkout]} · ${node.detail}`
      }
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
            'size-icon shrink-0',
            node.checkout === 'main' && !node.hidden
              ? 'text-foreground'
              : 'text-subtle-foreground',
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
        {node.checkout === 'main' && (
          <span className="sr-only">, main worktree</span>
        )}
        {node.current && <span className="sr-only">, current worktree</span>}
        {node.hidden && <span className="sr-only">, hidden worktree</span>}
        {node.hiddenCount && (
          <span className="sr-only">, {node.hiddenCount} hidden</span>
        )}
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
      {hint && (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The tree item names this pointer target. Its menu handles the keyboard.
        <span
          aria-hidden
          data-pointer-target
          title={hint}
          onPointerDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            onVisibility?.(node)
          }}
          className={cn(
            'flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md text-xs text-muted-foreground hover:bg-hover hover:text-foreground',
            !node.hidden &&
              !node.hiddenCount &&
              'opacity-0 group-hover/row:opacity-100 group-focus/row:opacity-100',
          )}
        >
          <EyeIcon className="size-icon" strokeWidth={1.75} />
          {node.hiddenCount}
        </span>
      )}
    </div>
  )
}
