import { describe, expect, it } from 'vitest'
import {
  dragLabel,
  dropLabel,
  groupZone,
  isCopyDrag,
  otherWorktreeMessage,
  planExplorerDrop,
} from '../src/pages/workbench/model/explorer-drag.ts'
import type { RowPlace } from '../src/pages/workbench/model/explorer.ts'

// Drags of entries of the Explorer (docs/architecture/workbench.md,
// "Explorer drags").

const tree = '/code/app'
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
      planExplorerDrop(
        [file('a.ts')],
        { kind: 'explorer', place: folder('src') },
        false,
      ),
    ).toEqual({
      kind: 'transfer',
      transfer: 'move',
      items: [file('a.ts')],
      place: folder('src'),
    })
    expect(
      planExplorerDrop(
        [file('a.ts')],
        { kind: 'explorer', place: file('src/b.ts') },
        true,
      ),
    ).toMatchObject({ transfer: 'copy', place: folder('src') })
  })

  it('does nothing for a move into the same folder or a folder into itself', () => {
    const into = (place: RowPlace) => ({ kind: 'explorer' as const, place })
    expect(
      planExplorerDrop([file('src/a.ts')], into(folder('src')), false),
    ).toBeUndefined()
    expect(
      planExplorerDrop([folder('src')], into(folder('src/lib')), false),
    ).toBeUndefined()
    // A copy into the same folder asks for a new name later.
    expect(
      planExplorerDrop([file('src/a.ts')], into(folder('src')), true),
    ).toMatchObject({ kind: 'transfer', transfer: 'copy' })
  })

  it('refuses another worktree with a reason, and moves no worktree', () => {
    expect(
      planExplorerDrop(
        [file('a.ts')],
        { kind: 'explorer', place: folder('src', '/code/other') },
        false,
      ),
    ).toEqual({ kind: 'refuse', message: otherWorktreeMessage })
    expect(
      planExplorerDrop(
        [root],
        { kind: 'explorer', place: folder('src') },
        false,
      ),
    ).toBeUndefined()
  })

  it('opens only the files in an editor group', () => {
    expect(
      planExplorerDrop(
        [folder('src'), file('a.ts')],
        { kind: 'editor', zone: 'left' },
        false,
      ),
    ).toEqual({ kind: 'open', files: [file('a.ts')], zone: 'left' })
    expect(
      planExplorerDrop(
        [folder('src')],
        { kind: 'editor', zone: 'center' },
        false,
      ),
    ).toBeUndefined()
  })

  it('pastes quoted paths in a terminal, for the shell of the engine', () => {
    expect(
      planExplorerDrop([file('a b.ts'), root], { kind: 'terminal' }, false),
    ).toEqual({ kind: 'paste', text: "'/code/app/a b.ts' /code/app " })
    const windows = 'C:\\code\\app'
    expect(
      planExplorerDrop(
        [file('a b.ts', windows), file('c.ts', windows)],
        { kind: 'terminal' },
        false,
      ),
    ).toEqual({
      kind: 'paste',
      text: '"C:\\code\\app\\a b.ts" C:\\code\\app\\c.ts ',
    })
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
})
