import { describe, expect, it, vi } from 'vitest'
import type { DirectoryItem } from '../src/pages/workbench/model/explorer'
import {
  placeOf,
  terminalFileLinks,
} from '../src/pages/workbench/model/terminal-files'

// Where a path that a terminal names is on the engine computer: in an open
// worktree, or outside them (docs/architecture/terminals.md, "Links").
describe('the place of a terminal path', () => {
  const unix = ['/home/me/repo', '/home/me/repo.feature']
  const windows = ['\\\\?\\C:\\Users\\me\\repo', 'D:\\work\\api']

  it.each([
    [
      'src/app/page.tsx',
      '/home/me/repo',
      { worktree: '/home/me/repo', path: 'src/app/page.tsx' },
    ],
    [
      './src/../build.rs',
      '/home/me/repo',
      { worktree: '/home/me/repo', path: 'build.rs' },
    ],
    [
      '../repo.feature/a.rs',
      '/home/me/repo',
      { worktree: '/home/me/repo.feature', path: 'a.rs' },
    ],
    [
      '/home/me/repo/crates/lib.rs',
      '/tmp',
      { worktree: '/home/me/repo', path: 'crates/lib.rs' },
    ],
    [
      'ui/button.tsx',
      '/home/me/repo/src',
      { worktree: '/home/me/repo', path: 'src/ui/button.tsx' },
    ],
    ['/home/me/repo', '/tmp', { worktree: '/home/me/repo', path: '' }],
    [
      '/home/me/other/a.rs',
      '/home/me/repo',
      { outside: '/home/me/other/a.rs' },
    ],
    ['../../etc/hosts', '/home/me/repo', { outside: '/home/etc/hosts' }],
  ])('places %s from %s on Unix', (path, folder, place) => {
    expect(placeOf(path, folder, unix)).toEqual(place)
  })

  it.each([
    [
      'src\\main.rs',
      'C:\\Users\\me\\repo',
      { worktree: '\\\\?\\C:\\Users\\me\\repo', path: 'src/main.rs' },
    ],
    [
      'c:/users/ME/repo/src/main.rs',
      'C:\\',
      { worktree: '\\\\?\\C:\\Users\\me\\repo', path: 'src/main.rs' },
    ],
    [
      'D:\\work\\api\\lib\\x.ts',
      'C:\\Users\\me\\repo',
      { worktree: 'D:\\work\\api', path: 'lib/x.ts' },
    ],
    [
      '..\\..\\Windows\\win.ini',
      'C:\\Users\\me\\repo',
      { outside: 'C:\\Users\\Windows\\win.ini' },
    ],
    ['E:\\x.txt', 'C:\\Users\\me\\repo', { outside: 'E:\\x.txt' }],
  ])('places %s from %s on Windows', (path, folder, place) => {
    expect(placeOf(path, folder, windows)).toEqual(place)
  })

  it('takes the deepest worktree that holds the path', () => {
    expect(
      placeOf('/home/me/repo/nested/a.rs', '/', [
        '/home/me/repo',
        '/home/me/repo/nested',
      ]),
    ).toEqual({ worktree: '/home/me/repo/nested', path: 'a.rs' })
  })
})

// What a click and a hover do with a path, on the folders of the engine.
describe('the file links of a terminal', () => {
  const folders: Record<string, DirectoryItem[]> = {
    '': [
      { name: 'src', kind: 'folder' },
      { name: 'README.md', kind: 'file' },
    ],
    src: [{ name: 'Main.rs', kind: 'file' }],
  }
  function host(worktree: string) {
    const calls = {
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse: vi.fn(),
    }
    const actions = terminalFileLinks({
      worktrees: [worktree],
      listDirectory: (_, path) =>
        folders[path]
          ? Promise.resolve(folders[path])
          : Promise.reject(new Error(`${path} does not exist.`)),
      ...calls,
    })
    return { actions, ...calls }
  }

  it('links the entries of an open worktree and nothing else', async () => {
    const { actions } = host('/repo')
    const check = (path: string) => actions.check({ path }, '/repo')
    expect(await check('src/Main.rs')).toBe(true)
    expect(await check('src')).toBe(true)
    expect(await check('/repo')).toBe(true)
    expect(await check('src/main.rs')).toBe(false)
    expect(await check('src/gone.rs')).toBe(false)
    expect(await check('/etc/hosts')).toBe(false)
  })

  it('opens a file at its line and column, and shows a folder', async () => {
    const { actions, openFile, showFolder } = host('/repo')
    actions.open({ path: './src/Main.rs', line: 12, column: 5 }, '/repo')
    actions.open({ path: 'src' }, '/repo')
    await vi.waitFor(() => {
      expect(openFile).toHaveBeenCalledWith('/repo', 'src/Main.rs', 12, 5)
      expect(showFolder).toHaveBeenCalledWith('/repo', 'src')
    })
  })

  it('takes the name on the disk on Windows', async () => {
    const { actions, openFile } = host('C:\\repo')
    expect(await actions.check({ path: 'src\\main.rs' }, 'C:\\repo')).toBe(true)
    actions.open({ path: 'c:\\REPO\\readme.md', line: 3 }, 'D:\\')
    await vi.waitFor(() =>
      expect(openFile).toHaveBeenCalledWith(
        'C:\\repo',
        'README.md',
        3,
        undefined,
      ),
    )
  })

  it('tells why a link opens nothing', async () => {
    const { actions, refuse, openFile } = host('/repo')
    actions.open({ path: '/etc/hosts' }, '/repo')
    actions.open({ path: 'src/gone.rs' }, '/repo')
    actions.open({ path: 'src/a.rs' }, '')
    await vi.waitFor(() =>
      expect(refuse.mock.calls).toEqual([
        ['/etc/hosts is not in an open folder of the workspace.'],
        ['src/a.rs is relative, and the folder of the terminal is not known.'],
        ['src/gone.rs does not exist.'],
      ]),
    )
    expect(openFile).not.toHaveBeenCalled()
  })
})
