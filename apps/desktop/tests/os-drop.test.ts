import { describe, expect, it } from 'vitest'
import {
  formatDroppedPaths,
  inWorktree,
  parentFolder,
  planDrop,
  remoteDropMessage,
  type DropContext,
  type DroppedItem,
} from '../src/pages/workbench/model/os-drop.ts'

const file = (real: string, path = real): DroppedItem => ({
  path,
  real,
  kind: 'file',
})
const folder = (real: string, path = real): DroppedItem => ({
  path,
  real,
  kind: 'folder',
})

describe('the paths of a drop on a terminal', () => {
  it('quote a path with a character of the shell, as the terminals of each system do', () => {
    expect(
      formatDroppedPaths(['/code/app/a.txt', "/tmp/it's here.md"], false),
    ).toBe(`/code/app/a.txt '/tmp/it'\\''s here.md' `)
    expect(
      formatDroppedPaths(
        ['C:\\code\\a.txt', '\\\\?\\C:\\Users\\Kim Lee\\b $x.txt'],
        true,
      ),
    ).toBe(`C:\\code\\a.txt "C:\\Users\\Kim Lee\\b $x.txt" `)
  })
})

describe('the folder of a dropped file', () => {
  it('is the root itself for an entry at the root of a drive', () => {
    expect(parentFolder('/home/kim/notes.txt')).toBe('/home/kim')
    expect(parentFolder('/notes.txt')).toBe('/')
    expect(parentFolder('C:\\notes.txt')).toBe('C:\\')
    expect(parentFolder('C:\\Users\\kim\\docs\\')).toBe('C:\\Users\\kim')
    expect(parentFolder('\\\\server\\share\\a.md')).toBe('\\\\server\\share')
  })
})

describe('the worktree of a dropped file', () => {
  it('is the deepest open worktree that holds it, with the path in it', () => {
    const trees = ['\\\\?\\C:\\code\\app', '\\\\?\\C:\\code\\app\\nested']
    expect(inWorktree('\\\\?\\C:\\code\\app\\src\\main.ts', trees)).toEqual({
      worktree: '\\\\?\\C:\\code\\app',
      path: 'src/main.ts',
    })
    expect(inWorktree('\\\\?\\C:\\code\\app\\nested\\a.md', trees)).toEqual({
      worktree: '\\\\?\\C:\\code\\app\\nested',
      path: 'a.md',
    })
    expect(inWorktree('/code/app2/a.md', ['/code/app'])).toBeUndefined()
    expect(inWorktree('/code/app/a.md', ['/code/app'])).toEqual({
      worktree: '/code/app',
      path: 'a.md',
    })
  })
})

describe('the plan of a drop', () => {
  const context: DropContext = {
    local: true,
    worktrees: ['/code/app'],
    workspace: true,
    windows: false,
  }
  const items = [file('/code/app/a.md'), folder('/tmp/docs')]

  it('refuses each drop on a window of a remote engine', () => {
    expect(
      planDrop({ kind: 'terminal' }, items, { ...context, local: false }),
    ).toEqual({ kind: 'refuse', message: remoteDropMessage })
  })

  it('pastes the paths in a terminal', () => {
    expect(planDrop({ kind: 'terminal' }, items, context)).toEqual({
      kind: 'paste',
      label: 'Paste paths',
      text: '/code/app/a.md /tmp/docs ',
    })
  })

  it('copies into the folder of an Explorer row, and adds folders on the rest of the Explorer', () => {
    expect(
      planDrop(
        { kind: 'explorer', folder: { worktree: '/code/app', path: 'src' } },
        items,
        context,
      ),
    ).toMatchObject({
      kind: 'copy',
      label: 'Copy into src',
      sources: ['/code/app/a.md', '/tmp/docs'],
      folder: 'src',
    })
    expect(
      planDrop(
        { kind: 'explorer', folder: { worktree: '/code/app', path: '' } },
        items,
        context,
      ),
    ).toMatchObject({ label: 'Copy into app' })
    expect(planDrop({ kind: 'explorer' }, items, context)).toEqual({
      kind: 'add-folders',
      label: 'Add to workspace',
      folders: ['/tmp/docs'],
    })
    expect(
      planDrop({ kind: 'explorer' }, [folder('/a'), folder('/b')], {
        ...context,
        workspace: false,
      }),
    ).toEqual({ kind: 'add-folders', label: 'Open folder', folders: ['/a'] })
    expect(
      planDrop({ kind: 'explorer' }, [file('/a.txt')], context),
    ).toBeUndefined()
  })

  it('opens the files of the worktrees in the editor, tells the other ones, and opens a folder', () => {
    expect(
      planDrop(
        { kind: 'editor' },
        [file('/code/app/a.md'), file('/tmp/b.md')],
        context,
      ),
    ).toEqual({
      kind: 'open-files',
      label: 'Open files',
      files: [{ worktree: '/code/app', path: 'a.md' }],
      outside: ['/tmp/b.md'],
    })
    expect(planDrop({ kind: 'editor' }, items, context)).toEqual({
      kind: 'open-folder',
      label: 'Open folder',
      folder: '/tmp/docs',
    })
  })
})
