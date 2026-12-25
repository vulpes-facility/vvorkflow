import { describe, expect, it } from 'vitest'
import {
  dropHint,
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

  it('shows the action of the zone before it has any paths', () => {
    expect(dropHint({ kind: 'terminal' }, context)).toBe('Paste paths')
    expect(dropHint({ kind: 'editor' }, context)).toBe('Open files or a folder')
    expect(dropHint({ kind: 'explorer' }, context)).toBe(
      'Add folders to workspace',
    )
    expect(
      dropHint({ kind: 'explorer' }, { ...context, workspace: false }),
    ).toBe('Open folder')
    for (const [path, name] of [
      ['', 'app'],
      ['src', 'src'],
    ] as const)
      expect(
        dropHint(
          { kind: 'explorer', folder: { worktree: '/code/app', path } },
          context,
        ),
      ).toBe(`Copy into ${name}`)
  })

  it('refuses each drop on a window of a remote engine', () => {
    for (const kind of ['terminal', 'editor', 'explorer'] as const)
      expect(dropHint({ kind }, { ...context, local: false })).toBeUndefined()
    expect(
      planDrop({ kind: 'terminal' }, items, { ...context, local: false }),
    ).toEqual({ kind: 'refuse', message: remoteDropMessage })
  })

  it('pastes the paths in a terminal', () => {
    expect(planDrop({ kind: 'terminal' }, items, context)).toEqual({
      kind: 'paste',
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
      name: 'src',
      sources: ['/code/app/a.md', '/tmp/docs'],
      folder: 'src',
    })
    expect(
      planDrop(
        { kind: 'explorer', folder: { worktree: '/code/app', path: '' } },
        items,
        context,
      ),
    ).toMatchObject({ name: 'app' })
    expect(planDrop({ kind: 'explorer' }, items, context)).toEqual({
      kind: 'add-folders',
      folders: ['/tmp/docs'],
    })
    expect(
      planDrop({ kind: 'explorer' }, [folder('/a'), folder('/b')], {
        ...context,
        workspace: false,
      }),
    ).toEqual({ kind: 'add-folders', folders: ['/a'] })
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
      files: [{ worktree: '/code/app', path: 'a.md' }],
      outside: ['/tmp/b.md'],
    })
    expect(planDrop({ kind: 'editor' }, items, context)).toEqual({
      kind: 'open-folder',
      folder: '/tmp/docs',
    })
  })
})
