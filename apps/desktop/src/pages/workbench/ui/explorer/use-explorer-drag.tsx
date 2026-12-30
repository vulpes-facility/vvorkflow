import { useEffect, useRef, useState } from 'react'
import { createStore, type Platform, type Store } from '@/shared/lib'
import { hasModal } from '../../model/command-input'
import type { RowPlace, TreeNode } from '../../model/explorer'
import type { RowOrder } from '../../model/explorer-order'
import {
  DRAG_DISTANCE,
  EXPAND_DELAY,
  copies,
  dragLabel,
  dropLabel,
  groupZone,
  isCopyDrag,
  planExplorerDrop,
  type ExplorerDropPlan,
  type ExplorerDropTarget,
  type GroupZone,
} from '../../model/explorer-drag'
import { pastePathsEvent, systemDragEvent } from '../../model/os-drop'
import { shellOf } from '../../model/paste-paths'
import { ExplorerDragLayer } from './explorer-drag-layer'

/** What a drag of entries of the Explorer asks of the tree and the page. */
export interface ExplorerDragHost {
  platform: Platform
  order?: ReadonlyMap<string, RowOrder>
  /** The node of a row of the tree, by its id. */
  nodeOf: (id: string) => TreeNode | undefined
  /** The place of a node, or none for a repository. */
  placeOf: (node: TreeNode) => RowPlace | undefined
  /** The entries that a drag of `node` takes: the selection, or the row alone. */
  itemsOf: (node: TreeNode) => RowPlace[]
  /** Whether a row can open and is closed. */
  closed: (node: TreeNode) => boolean
  /** Opens a closed row. */
  expand: (id: string) => void
  /** Moves or copies entries into a folder, by the rule of a paste. */
  transfer?: (kind: 'copy' | 'move', items: RowPlace[], place: RowPlace) => void
  /** Opens files in the editor group of `group`, or splits it at `zone`. */
  openFiles?: (files: RowPlace[], group: Element, zone: GroupZone) => void
  /** Tells why a drop on a terminal pastes nothing. */
  refuse?: (message: string) => void
}

interface Found {
  target: ExplorerDropTarget
  element: Element
  node?: TreeNode
}

interface Pending {
  pointer: number
  /** The tree that has the capture of the pointer during the drag. */
  list?: Element
  x: number
  y: number
  node: TreeNode
  /** The dragged entries, after the pointer moved far enough. */
  items?: RowPlace[]
  copy: boolean
  /** The last point of the pointer during the drag. */
  at?: { x: number; y: number }
  found?: Found & { plan?: ExplorerDropPlan }
  ordering?: boolean
  place?: () => void
  hover?: string
  timer?: number
}

/** The highlight of the target and the badge at the pointer. */
export interface Shown {
  x: number
  y: number
  label: string
  copy: boolean
  box?: { left: number; top: number; width: number; height: number }
  row?: boolean
  hint?: string
}

/** The shown state of a drag, which only its layer reads. */
export type ShownStore = Store<Shown | undefined>

/** The half or the whole of a group box that a drop at `zone` fills. */
function zoneBox(rect: DOMRect, zone: GroupZone) {
  const { left, top, width, height } = rect
  switch (zone) {
    case 'left':
      return { left, top, width: width / 2, height }
    case 'right':
      return { left: left + width / 2, top, width: width / 2, height }
    case 'top':
      return { left, top, width, height: height / 2 }
    case 'bottom':
      return { left, top: top + height / 2, width, height: height / 2 }
    case 'center':
      return { left, top, width, height }
  }
}

/** The target of a drop under a point of the page. */
function targetAt(
  host: ExplorerDragHost,
  under: Element | null,
  x: number,
  y: number,
) {
  if (!under) return
  const row = under.closest<HTMLElement>('[role="treeitem"][data-node-id]')
  const node = row && host.nodeOf(row.dataset.nodeId ?? '')
  const place = node && host.placeOf(node)
  if (row && node && place)
    return { target: { kind: 'explorer', place }, element: row, node } as Found
  const terminal = under.closest<HTMLElement>('[data-drop-zone="terminal"]')
  if (terminal)
    return {
      target: { kind: 'terminal', shell: shellOf(terminal.dataset.shell) },
      element: terminal,
    } as Found
  const group =
    under.closest('[data-drop-zone="editor"]') && under.closest('.dv-groupview')
  if (!group) return
  // The tab strip of a group opens the files in it.
  const zone = under.closest('.dv-tabs-and-actions-container')
    ? 'center'
    : groupZone(group.getBoundingClientRect(), { x, y })
  return { target: { kind: 'editor', zone }, element: group } as Found
}

/**
 * A drag of entries of the Explorer with the mouse
 * (docs/architecture/workbench.md, "Explorer drags"): pointer events with a
 * capture on the tree, as the tab drags of dockview, so that no drag and
 * drop of HTML runs and the drops of the system stay with Tauri. The drag
 * starts after a move of `DRAG_DISTANCE`, so a click with a modifier still
 * selects. A drop on a row moves or copies, a drop on an editor group opens
 * or splits, and a drop on a terminal pastes the paths. Escape, a blur of
 * the window, a resize of the window, a modal dialog, a drag of the system
 * and a cancel of the pointer end it with no change. As in a drag of the system, the page gets
 * no other key during the drag.
 */
export function useExplorerDrag(host: ExplorerDragHost) {
  // The handlers of the window and the timer read the host of the last
  // render, whose rows can have changed after a folder opened.
  const latest = useRef(host)
  useEffect(() => {
    latest.current = host
  })
  const pending = useRef<Pending | undefined>(undefined)
  // A drag ends with no click on its row: the tree takes the next click of
  // the mouse, and the next press forgets it.
  const ended = useRef(false)
  const [store] = useState(() => createStore<Shown | undefined>(undefined))
  const listeners = useRef<AbortController | undefined>(undefined)

  function stop() {
    const drag = pending.current
    if (drag?.timer) window.clearTimeout(drag.timer)
    // The click of the release can come long after a cancel, such as a
    // resize or Escape, which gives back the pointer before the release.
    if (drag?.items) ended.current = true
    pending.current = undefined
    if (drag?.list?.hasPointerCapture(drag.pointer))
      drag.list.releasePointerCapture(drag.pointer)
    listeners.current?.abort()
    listeners.current = undefined
    delete document.documentElement.dataset.explorerDrag
    store.set(undefined)
  }
  // A tree that goes away during a drag leaves no listener and no cursor.
  useEffect(
    () => () => {
      const drag = pending.current
      if (drag?.timer) window.clearTimeout(drag.timer)
      listeners.current?.abort()
      delete document.documentElement.dataset.explorerDrag
    },
    [],
  )

  function update(x: number, y: number) {
    const drag = pending.current
    if (!drag?.items) return
    const host = latest.current
    drag.at = { x, y }
    const under = document.elementFromPoint(x, y)
    drag.place = undefined
    // Worktree paths still paste on terminals. Only sibling rows have an
    // insertion edge. A project and a hidden checkout carry no file paths.
    if (
      drag.ordering &&
      (!drag.items.length || !under?.closest('[data-drop-zone="terminal"]'))
    ) {
      drag.found = undefined
      const order = host.order?.get(drag.node.id)
      const row = under?.closest<HTMLElement>('[role="treeitem"][data-node-id]')
      const id = row?.dataset.nodeId
      const shown: Shown = {
        x,
        y,
        label: drag.node.label,
        copy: false,
        row: true,
      }
      if (row && id && order?.siblings.has(id) && id !== drag.node.id) {
        const rect = row.getBoundingClientRect()
        const edge = y < rect.top + rect.height / 2 ? 'before' : 'after'
        drag.place = () => order.place(id, edge)
        shown.hint = edge === 'before' ? 'Move before' : 'Move after'
        shown.box = {
          left: rect.left,
          width: rect.width,
          height: 2,
          top: (edge === 'before' ? rect.top : rect.bottom) - 1,
        }
      }
      document.documentElement.dataset.explorerDrag = drag.place
        ? 'move'
        : 'none'
      store.set(shown)
      return
    }
    const found = targetAt(host, under, x, y)
    const plan =
      found &&
      planExplorerDrop(drag.items, found.target, drag.copy, host.platform)
    drag.found = found && { ...found, plan }
    // A closed folder under the drag opens after a while.
    const node = found?.node
    const hover = node && host.closed(node) ? node.id : undefined
    if (hover !== drag.hover) {
      if (drag.timer) window.clearTimeout(drag.timer)
      drag.hover = hover
      drag.timer = hover
        ? window.setTimeout(() => {
            if (pending.current !== drag) return
            if (hasModal()) return stop()
            latest.current.expand(hover)
          }, EXPAND_DELAY)
        : undefined
    }
    const rect = found?.element.getBoundingClientRect()
    // A refused target shows its reason and no highlight.
    const ok = plan && plan.kind !== 'refuse'
    // Only a move or a copy of entries copies: a paste or an open does not.
    const copy = copies(plan)
    document.documentElement.dataset.explorerDrag = ok
      ? copy
        ? 'copy'
        : 'move'
      : 'none'
    store.set({
      x,
      y,
      label: dragLabel(drag.items),
      copy,
      box:
        rect && ok
          ? plan.kind === 'open'
            ? zoneBox(rect, plan.zone)
            : rect
          : undefined,
      row: found?.target.kind === 'explorer',
      hint: plan && dropLabel(plan),
    })
  }

  function drop() {
    const drag = pending.current
    const found = drag?.found
    const items = drag?.items
    const copy = !!drag?.copy
    stop()
    if (drag?.place) return drag.place()
    if (!found?.plan || !items) return
    const { target, plan, element } = found
    const host = latest.current
    // A refusal of the Explorer tells its reason, as a paste does.
    if (target.kind === 'explorer')
      host.transfer?.(copy ? 'copy' : 'move', items, target.place)
    else if (plan.kind === 'refuse') host.refuse?.(plan.message)
    else if (plan.kind === 'paste')
      element.dispatchEvent(
        new CustomEvent(pastePathsEvent, { detail: plan.text }),
      )
    else if (plan.kind === 'open')
      host.openFiles?.(plan.files, element, plan.zone)
  }

  function begin(list: Element, pointer: number) {
    const drag = pending.current
    if (!drag) return
    drag.items = latest.current.itemsOf(drag.node)
    drag.ordering = latest.current.order?.has(drag.node.id)
    if (!drag.items.length && !drag.ordering) return stop()
    list.setPointerCapture(pointer)
    drag.list = list
    const controller = new AbortController()
    listeners.current = controller
    const { signal } = controller
    // The held keys change a move to a copy and back during the drag, and
    // no other key reaches the page, so no key opens a dialog or a rename.
    const keys = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') return stop()
      const current = pending.current
      if (!current?.at) return
      const copy = isCopyDrag(event, latest.current.platform)
      if (copy === current.copy) return
      current.copy = copy
      update(current.at.x, current.at.y)
    }
    window.addEventListener('keydown', keys, { capture: true, signal })
    window.addEventListener('keyup', keys, { capture: true, signal })
    window.addEventListener('blur', stop, { signal })
    // A resize moves the targets under a pointer that stays, so the plan and
    // the badge would be stale: it ends the drag, as a blur does.
    window.addEventListener('resize', stop, { signal })
    // A drag of the system over the window ends this drag.
    window.addEventListener(systemDragEvent, stop, { signal })
    // A modal dialog that opens by another way ends it too.
    const dialogs = new MutationObserver(() => {
      if (hasModal()) stop()
    })
    dialogs.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ['open', 'hidden', 'data-closed'],
    })
    signal.addEventListener('abort', () => dialogs.disconnect())
  }

  /** Arms a drag at a press on a row. */
  function press(node: TreeNode, event: React.PointerEvent) {
    stop()
    ended.current = false
    const { platform, placeOf } = latest.current
    if (
      !event.isPrimary ||
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      // Control with a click opens the menu on macOS.
      (platform === 'macos' && event.ctrlKey) ||
      (!placeOf(node) && !latest.current.order?.has(node.id))
    )
      return
    pending.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      node,
      copy: isCopyDrag(event, platform),
    }
  }

  const listProps = {
    onPointerMove: (event: React.PointerEvent) => {
      const drag = pending.current
      if (!drag || event.pointerId !== drag.pointer) return
      if (!(event.buttons & 1) || hasModal()) return stop()
      if (!drag.items) {
        const moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y)
        if (moved <= DRAG_DISTANCE) return
        begin(event.currentTarget, event.pointerId)
      }
      drag.copy = isCopyDrag(event, latest.current.platform)
      update(event.clientX, event.clientY)
    },
    onPointerUp: (event: React.PointerEvent) => {
      const drag = pending.current
      if (!drag || event.pointerId !== drag.pointer) return
      if (!drag.items || event.button !== 0 || hasModal()) return stop()
      drag.copy = isCopyDrag(event, latest.current.platform)
      update(event.clientX, event.clientY)
      drop()
    },
    onPointerCancel: stop,
    onLostPointerCapture: () => {
      if (pending.current?.items) stop()
    },
    // A press on the tree, also not on a row, starts a new gesture.
    onPointerDownCapture: () => {
      ended.current = false
    },
    // The click after a drag does not select or open its row. A click of the
    // keyboard, with no press, always goes on.
    onClickCapture: (event: React.MouseEvent) => {
      if (!ended.current || event.detail === 0) return
      ended.current = false
      event.stopPropagation()
      event.preventDefault()
    },
  }

  return { press, listProps, layer: <ExplorerDragLayer store={store} /> }
}
