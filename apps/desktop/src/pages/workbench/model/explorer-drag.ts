import type { SessionShell } from '@/shared/api'
import { childPath, type Platform, relativeName } from '@/shared/lib'
import { canTransfer, folderOf, type RowPlace } from './explorer'
import { worktreeName } from './display-path'
import { pastePaths } from './paste-paths'

/**
 * A drag of entries of the Explorer with the mouse
 * (docs/architecture/workbench.md, "Explorer drags"): the rules, with no
 * access to the page.
 */

/** How long a drag rests on a closed folder before the folder opens. */
export const EXPAND_DELAY = 800

/** How far the pointer moves with its button down before a drag starts. */
export const DRAG_DISTANCE = 6

/**
 * Whether the held keys make a drop in the Explorer a copy, as in VS Code:
 * Ctrl on Windows and Linux, and Option on macOS. Else the drop moves.
 */
export function isCopyDrag(
  keys: { ctrlKey: boolean; altKey: boolean },
  platform: Platform,
): boolean {
  return platform === 'macos' ? keys.altKey : keys.ctrlKey
}

/** The part of an editor group under the pointer. */
export type GroupZone = 'center' | 'left' | 'right' | 'top' | 'bottom'

/**
 * The part of the box of an editor group that holds `point`: the outer
 * quarter of a side splits the group on that side, the nearest side first,
 * and the middle opens the files in the group.
 */
export function groupZone(
  box: { left: number; top: number; width: number; height: number },
  point: { x: number; y: number },
): GroupZone {
  const x = (point.x - box.left) / box.width
  const y = (point.y - box.top) / box.height
  const sides = [
    { zone: 'left', distance: x },
    { zone: 'right', distance: 1 - x },
    { zone: 'top', distance: y },
    { zone: 'bottom', distance: 1 - y },
  ] as const
  const nearest = sides.reduce((a, b) => (b.distance < a.distance ? b : a))
  return nearest.distance < 0.25 ? nearest.zone : 'center'
}

/** The target of a drop under the pointer. */
export type ExplorerDropTarget =
  /** A row of the Explorer; a file row stands for its folder. */
  | { kind: 'explorer'; place: RowPlace }
  /** An editor group, or its tab strip, which opens the files in it. */
  | { kind: 'editor'; zone: GroupZone }
  /** A terminal, and the shell that the engine tells for its session. */
  | { kind: 'terminal'; shell?: SessionShell }

/** What a drop of entries of the Explorer does at its target. */
export type ExplorerDropPlan =
  | {
      kind: 'transfer'
      transfer: 'copy' | 'move'
      items: RowPlace[]
      place: RowPlace
    }
  | { kind: 'open'; files: RowPlace[]; zone: GroupZone }
  | { kind: 'paste'; text: string }
  | { kind: 'refuse'; message: string }

export const otherWorktreeMessage =
  'All items and the destination must be in the same worktree.'

/**
 * The plan of a drop of `items` at `target`, in an app on `platform`, or
 * none when the drop does nothing there, such as a move into the folder of
 * the items. A worktree moves to no folder, and a drop on an editor group
 * takes only the files.
 */
export function planExplorerDrop(
  items: readonly RowPlace[],
  target: ExplorerDropTarget,
  copy: boolean,
  platform: Platform,
): ExplorerDropPlan | undefined {
  if (!items.length) return
  switch (target.kind) {
    case 'terminal':
      // The shell of a terminal runs on the engine of the worktree.
      return pastePaths(
        target.shell,
        platform,
        items.map(({ worktree, path }) => childPath(worktree, path)),
      )
    case 'editor': {
      const files = items.filter(({ kind }) => kind === 'file')
      return files.length
        ? { kind: 'open', files, zone: target.zone }
        : undefined
    }
    case 'explorer': {
      const place =
        target.place.kind === 'file'
          ? {
              ...target.place,
              kind: 'folder' as const,
              path: folderOf(target.place),
            }
          : target.place
      if (items.some(({ kind }) => kind === 'worktree')) return
      if (items.some(({ worktree }) => worktree !== place.worktree))
        return { kind: 'refuse', message: otherWorktreeMessage }
      if (!items.every((item) => canTransfer(item, place, !copy))) return
      return {
        kind: 'transfer',
        transfer: copy ? 'copy' : 'move',
        items: [...items],
        place,
      }
    }
  }
}

/** The words of the target of a plan, for the label next to its highlight. */
export function dropLabel(plan: ExplorerDropPlan): string {
  switch (plan.kind) {
    case 'transfer': {
      const name =
        relativeName(plan.place.path) || worktreeName(plan.place.worktree)
      return `${plan.transfer === 'copy' ? 'Copy' : 'Move'} into ${name}`
    }
    case 'open':
      return plan.zone === 'center'
        ? 'Open in this group'
        : `Split ${plan.zone === 'top' ? 'up' : plan.zone === 'bottom' ? 'down' : plan.zone}`
    case 'paste':
      return 'Paste paths'
    case 'refuse':
      return plan.message
  }
}

/** Whether a plan copies, so that its badge shows **Copy**. */
export function copies(plan: ExplorerDropPlan | undefined): boolean {
  return plan?.kind === 'transfer' && plan.transfer === 'copy'
}

/** The gap between the pointer and its badge, and the least room at an edge. */
const BADGE_GAP = 14
const BADGE_EDGE = 4

/** The room of the badge on one axis of the window, apart from its edges. */
export function badgeRoom(room: number): number {
  return Math.max(0, room - 2 * BADGE_EDGE)
}

/**
 * The start of the badge on one axis: after the pointer, or before it when
 * the badge does not fit there, and never out of the window.
 */
export function badgeStart(point: number, size: number, room: number): number {
  const after = point + BADGE_GAP
  if (after + size <= room - BADGE_EDGE) return after
  return Math.max(BADGE_EDGE, point - BADGE_GAP - size)
}

/** The words of the dragged items, for the badge next to the pointer. */
export function dragLabel(items: readonly RowPlace[]): string {
  if (items.length !== 1) return `${items.length} items`
  const [item] = items
  return relativeName(item!.path) || worktreeName(item!.worktree)
}
