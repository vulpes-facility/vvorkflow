import { describe, expect, it } from 'vitest'
import {
  badgeRoom,
  badgeStart,
  copies,
  dragLabel,
  dropLabel,
  groupZone,
  isCopyDrag,
  otherWorktreeMessage,
  planExplorerDrop,
  type ExplorerDropTarget,
} from '../src/pages/workbench/model/explorer-drag.ts'
import type { RowPlace } from '../src/pages/workbench/model/explorer.ts'
import { otherProgramMessage } from '../src/pages/workbench/model/paste-paths.ts'

// Drags of entries of the Explorer (docs/architecture/workbench.md,
// "Explorer drags").

const tree = '/code/app'
/** The plan of a drop in an app on Linux. */
const plan = (
  items: readonly RowPlace[],
  target: ExplorerDropTarget,
  copy: boolean,
) => planExplorerDrop(items, target, copy, 'linux')
const file = (path: string, worktree = tree): RowPlace => ({
  kind: 'file',
  worktree,
  path,
})
const folder = (path: string, worktree = tree): RowPlace => ({
  kind: 'folder',
  worktree,
  path,
})
const root: RowPlace = { kind: 'worktree', worktree: tree, path: '' }

describe('isCopyDrag', () => {
  it('copies with Ctrl on Windows and Linux, and with Option on macOS', () => {
    const ctrl = { ctrlKey: true, altKey: false }
    const alt = { ctrlKey: false, altKey: true }
    expect(isCopyDrag(ctrl, 'windows')).toBe(true)
    expect(isCopyDrag(ctrl, 'linux')).toBe(true)
    expect(isCopyDrag(alt, 'windows')).toBe(false)
    expect(isCopyDrag(alt, 'macos')).toBe(true)
    expect(isCopyDrag(ctrl, 'macos')).toBe(false)
  })
})

describe('groupZone', () => {
  const box = { left: 100, top: 50, width: 400, height: 200 }
  it('splits at the outer quarter of the nearest side, and opens in the middle', () => {
    expect(groupZone(box, { x: 300, y: 150 })).toBe('center')
    expect(groupZone(box, { x: 120, y: 150 })).toBe('left')
    expect(groupZone(box, { x: 480, y: 150 })).toBe('right')
    expect(groupZone(box, { x: 300, y: 60 })).toBe('top')
    expect(groupZone(box, { x: 300, y: 240 })).toBe('bottom')
    // Near a corner, the nearer side wins.
    expect(groupZone(box, { x: 110, y: 90 })).toBe('left')
  })
})

describe('planExplorerDrop', () => {
  it('moves or copies into a folder, and a file row stands for its folder', () => {
    expect(
      plan([file('a.ts')], { kind: 'explorer', place: folder('src') }, false),
    ).toEqual({
      kind: 'transfer',
      transfer: 'move',
      items: [file('a.ts')],
      place: folder('src'),
    })
    expect(
      plan([file('a.ts')], { kind: 'explorer', place: file('src/b.ts') }, true),
    ).toMatchObject({ transfer: 'copy', place: folder('src') })
  })

  it('does nothing for a move into the same folder or a folder into itself', () => {
    const into = (place: RowPlace) => ({ kind: 'explorer' as const, place })
    expect(plan([file('src/a.ts')], into(folder('src')), false)).toBeUndefined()
    expect(
      plan([folder('src')], into(folder('src/lib')), false),
    ).toBeUndefined()
    // A copy into the same folder asks for a new name later.
    expect(plan([file('src/a.ts')], into(folder('src')), true)).toMatchObject({
      kind: 'transfer',
      transfer: 'copy',
    })
  })

  it('refuses another worktree with a reason, and moves no worktree', () => {
    expect(
      plan(
        [file('a.ts')],
        { kind: 'explorer', place: folder('src', '/code/other') },
        false,
      ),
    ).toEqual({ kind: 'refuse', message: otherWorktreeMessage })
    expect(
      plan([root], { kind: 'explorer', place: folder('src') }, false),
    ).toBeUndefined()
  })

  it('opens only the files in an editor group', () => {
    expect(
      plan(
        [folder('src'), file('a.ts')],
        { kind: 'editor', zone: 'left' },
        false,
      ),
    ).toEqual({ kind: 'open', files: [file('a.ts')], zone: 'left' })
    expect(
      plan([folder('src')], { kind: 'editor', zone: 'center' }, false),
    ).toBeUndefined()
  })

  it('pastes quoted paths in a terminal, for the shell that its engine tells', () => {
    expect(
      plan([file('a b.ts'), root], { kind: 'terminal', shell: 'posix' }, false),
    ).toEqual({ kind: 'paste', text: "'/code/app/a b.ts' '/code/app' " })
    const windows = 'C:\\code\\app'
    expect(
      plan(
        [file('a b.ts', windows), file('c.ts', windows)],
        { kind: 'terminal', shell: 'cmd' },
        false,
      ),
    ).toEqual({
      kind: 'paste',
      text: '"C:\\code\\app\\a b.ts" "C:\\code\\app\\c.ts" ',
    })
    // The worktree never chooses the quotes: an unknown program takes no paste.
    expect(
      plan([file('a.ts')], { kind: 'terminal', shell: 'other' }, true),
    ).toEqual({ kind: 'refuse', message: otherProgramMessage })
  })
})

describe('the labels of a drag', () => {
  it('names the target and the items', () => {
    expect(
      dropLabel({
        kind: 'transfer',
        transfer: 'copy',
        items: [],
        place: folder('src/lib'),
      }),
    ).toBe('Copy into lib')
    expect(
      dropLabel({ kind: 'transfer', transfer: 'move', items: [], place: root }),
    ).toBe('Move into app')
    expect(dropLabel({ kind: 'open', files: [], zone: 'top' })).toBe('Split up')
    expect(dropLabel({ kind: 'open', files: [], zone: 'center' })).toBe(
      'Open in this group',
    )
    expect(dragLabel([file('src/a.ts')])).toBe('a.ts')
    expect(dragLabel([file('a.ts'), folder('src')])).toBe('2 items')
  })

  it('shows Copy only for a copy of entries, not for a paste or an open', () => {
    const place = folder('src')
    expect(
      copies({ kind: 'transfer', transfer: 'copy', items: [], place }),
    ).toBe(true)
    expect(
      copies({ kind: 'transfer', transfer: 'move', items: [], place }),
    ).toBe(false)
    expect(copies({ kind: 'paste', text: "'/a' " })).toBe(false)
    expect(copies({ kind: 'open', files: [], zone: 'right' })).toBe(false)
    expect(copies(undefined)).toBe(false)
  })

  it('puts the badge after the pointer, or before it at the edge of the window', () => {
    expect(badgeStart(100, 200, 1440)).toBe(114)
    // At x = 1430 of 1440, the badge goes to the left of the pointer.
    expect(badgeStart(1430, 200, 1440)).toBe(1216)
    // A badge wider than the room before the pointer starts at the edge.
    expect(badgeStart(100, 1400, 1440)).toBe(4)
    // The badge is never wider than the window, apart from its edges.
    expect(badgeRoom(320)).toBe(312)
    expect(badgeRoom(6)).toBe(0)
  })
})
