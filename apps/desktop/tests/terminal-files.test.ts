import { describe, expect, it, vi } from 'vitest'
import type {
  ExternalTarget,
  Location,
  RemoteFileClass,
} from '../src/shared/api'
import type { DirectoryItem } from '../src/pages/workbench/model/explorer'
import {
  linkMenu,
  opensInDefaultApp,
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
      platform: 'linux',
      ...calls,
    })
    return { actions, ...calls }
  }

  it('links the entries of an open worktree and nothing else', async () => {
    const { actions } = host('/repo')
    const check = async (path: string) =>
      (await actions.check({ path }, '/repo')) !== undefined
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
    expect(
      await actions.check({ path: 'src\\main.rs' }, 'C:\\repo'),
    ).toBeDefined()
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

describe('the default app of terminal file links', () => {
  it.each([
    ['site/page.en.HTML', ['html'], true],
    ['report.htm', ['HTM'], true],
    ['page.HTML.txt', ['html'], false],
    ['page.html/README', ['html'], false],
    ['html', ['html'], false],
    ['page.html', [], false],
    ['report.pdf', ['pdf'], true],
  ] as const)(
    'matches only the last extension of %s with %j',
    (name, list, opens) => {
      expect(opensInDefaultApp(name, list)).toBe(opens)
    },
  )

  function links(name: string, remote = false) {
    const external = vi.fn()
    const refuse = vi.fn()
    const openFile = vi.fn()
    const openLoose = vi.fn()
    const classify = vi
      .fn<() => Promise<RemoteFileClass>>()
      .mockResolvedValue('other')
    const actions = terminalFileLinks({
      worktrees: ['/repo'],
      listDirectory: async () => [{ name, kind: 'file' }],
      locate: async () => ({ kind: 'loose', token: 'outside', name }),
      platform: 'linux',
      defaultAppExtensions: ['html', 'htm', 'exe', 'lnk'],
      showFolder: vi.fn(),
      external,
      classify,
      refuse,
      openFile,
      remote,
      openLoose: remote ? undefined : openLoose,
    })
    return { actions, external, classify, refuse, openFile, openLoose }
  }

  it.each([false, true])(
    'checks the entry again on a click and keeps its location in the tab (remote %s)',
    async (remote) => {
      const { actions, openFile, external, classify } = links(
        'page.HTML',
        remote,
      )
      const target = { path: 'page.HTML', line: 3, column: 5 }
      const menu = await actions.check(target, '/repo')
      expect(menu?.menu[0]?.label).toBe('Open in tab')
      classify.mockClear()
      actions.open(target, '/repo')
      const entry = { worktree: '/repo', path: target.path }
      await vi.waitFor(() =>
        expect(external).toHaveBeenCalledWith(entry, 'open'),
      )
      expect(classify).toHaveBeenCalledWith(entry)
      expect(openFile).not.toHaveBeenCalled()
      menu?.menu[0]?.run?.()
      expect(openFile).toHaveBeenCalledWith('/repo', target.path, 3, 5)
    },
  )

  it.each([false, true])(
    'uses the loose token and offers a tab only on the local engine (remote %s)',
    async (remote) => {
      const { actions, external, classify, openLoose } = links(
        'report.htm',
        remote,
      )
      const target = { path: '/tmp/report.htm', line: 4 }
      actions.open(target, '/repo')
      await vi.waitFor(() =>
        expect(external).toHaveBeenCalledWith({ token: 'outside' }, 'open'),
      )
      expect(classify).toHaveBeenCalledWith({ token: 'outside' })
      expect(openLoose).not.toHaveBeenCalled()
      const menu = await actions.check(target, '/repo')
      expect(menu?.menu[0]?.label).toBe(
        remote ? 'Open in default app' : 'Open in tab',
      )
      if (!remote) {
        menu?.menu[0]?.run?.()
        expect(openLoose).toHaveBeenCalledWith('outside', 4, undefined)
      }
    },
  )

  it.each(['app.EXE', 'shortcut.lnk', 'script.html'])(
    'refuses %s even when its extension is selected',
    async (name) => {
      const { actions, external, refuse, classify, openFile } = links(name)
      classify.mockResolvedValue('executable')
      actions.open({ path: name }, '/repo')
      await vi.waitFor(() =>
        expect(refuse).toHaveBeenCalledWith(
          expect.stringMatching(/program or shortcut/),
        ),
      )
      expect(external).not.toHaveBeenCalled()
      expect(openFile).not.toHaveBeenCalled()
    },
  )

  it('does not open a file whose class changed or cannot be read after hover', async () => {
    const { actions, external, refuse, classify } = links('index.html', true)
    const target = { path: '/tmp/index.html' }
    await actions.check(target, '/repo')
    classify.mockRejectedValue(new Error('Unavailable'))
    actions.open(target, '/repo')
    await vi.waitFor(() => expect(refuse).toHaveBeenCalledOnce())
    expect(external).not.toHaveBeenCalled()
  })
})

// The engine finds a path in its home folder by the rules of its computer,
// among the worktrees of the workbench.
describe('the home folder paths of a terminal', () => {
  const answers: Record<string, Location> = {
    '~/repo/src/a.rs': {
      kind: 'worktree',
      worktree: '/home/me/repo',
      path: 'src/a.rs',
      entry: 'file',
    },
    '~\\repo\\src': {
      kind: 'worktree',
      worktree: 'C:\\Users\\me\\repo',
      path: 'src',
      entry: 'folder',
    },
    '~/notes.md': { kind: 'loose', token: 't', name: 'notes.md' },
  }
  const worktrees = ['/home/me/repo', 'C:\\Users\\me\\repo']
  const host = (
    locate?: (path: string, known: readonly string[]) => Promise<Location>,
    known: readonly string[] = worktrees,
  ) => {
    const calls = {
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse: vi.fn(),
    }
    const actions = terminalFileLinks({
      worktrees: known,
      listDirectory: () => Promise.reject(new Error('not listed')),
      locate,
      platform: 'linux',
      ...calls,
    })
    return { actions, ...calls }
  }
  const engine = (path: string) =>
    Promise.resolve(answers[path] ?? ({ kind: 'none' } as Location))

  it('links an entry of an open worktree and a file that the engine found outside them', async () => {
    const { actions } = host(engine)
    const check = async (path: string) =>
      (await actions.check({ path }, '/tmp')) !== undefined
    expect(await check('~/repo/src/a.rs')).toBe(true)
    expect(await check('~\\repo\\src')).toBe(true)
    expect(await check('~/notes.md')).toBe(true)
    expect(await check('~/gone.md')).toBe(false)
  })

  it('opens the entry that the engine found, and tells why it opens nothing else', async () => {
    const { actions, openFile, showFolder, refuse } = host(engine)
    actions.open({ path: '~/repo/src/a.rs', line: 4 }, '/tmp')
    actions.open({ path: '~\\repo\\src' }, 'C:\\')
    actions.open({ path: '~/notes.md' }, '/tmp')
    actions.open({ path: '~/gone.md' }, '/tmp')
    await vi.waitFor(() => {
      expect(openFile).toHaveBeenCalledWith(
        '/home/me/repo',
        'src/a.rs',
        4,
        undefined,
      )
      expect(showFolder).toHaveBeenCalledWith('C:\\Users\\me\\repo', 'src')
      expect(refuse.mock.calls).toEqual([
        ['~/notes.md is not in an open folder of the workspace.'],
        [
          '~/gone.md does not exist on the engine computer, or the engine does not share it.',
        ],
      ])
    })
  })

  it('asks among the worktrees of the workbench, and links no other worktree', async () => {
    const asked = vi.fn(engine)
    const { actions, openFile, refuse } = host(asked, ['/home/me/repo'])
    expect(
      await actions.check({ path: '~/repo/src/a.rs' }, '/tmp'),
    ).toBeDefined()
    expect(asked).toHaveBeenCalledWith('~/repo/src/a.rs', ['/home/me/repo'])
    // An answer of a worktree that the workbench does not have is no link.
    expect(
      await actions.check({ path: '~\\repo\\src' }, 'C:\\'),
    ).toBeUndefined()
    actions.open({ path: '~\\repo\\src' }, 'C:\\')
    await vi.waitFor(() =>
      expect(refuse).toHaveBeenCalledWith(
        '~\\repo\\src does not exist on the engine computer, or the engine does not share it.',
      ),
    )
    expect(openFile).not.toHaveBeenCalled()
  })

  // A window of the local engine opens a file outside the worktrees in a
  // tab after its question (docs/architecture/files.md, "Files outside the
  // worktrees"); a PDF or an Office document keeps the notice.
  it('opens a file outside the worktrees in a tab of a local window, by Ctrl+click and by its menu', async () => {
    const answers: Record<string, Location> = {
      '~/notes.md': { kind: 'loose', token: 't', name: 'notes.md' },
      '~/report.pdf': { kind: 'loose', token: 'p', name: 'report.pdf' },
    }
    const openLoose = vi.fn()
    const refuse = vi.fn()
    const actions = terminalFileLinks({
      worktrees,
      listDirectory: () => Promise.reject(new Error('not listed')),
      locate: (path) =>
        Promise.resolve(answers[path] ?? ({ kind: 'none' } as Location)),
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse,
      openLoose,
      external: vi.fn(),
      platform: 'linux',
    })
    actions.open({ path: '~/notes.md', line: 3, column: 2 }, '/tmp')
    actions.open({ path: '~/report.pdf' }, '/tmp')
    await vi.waitFor(() => {
      expect(openLoose.mock.calls).toEqual([['t', 3, 2]])
      expect(refuse.mock.calls).toEqual([
        [
          '~/report.pdf is not in an open folder of the workspace. Right-click the link to open it in another app.',
        ],
      ])
    })
    const menu = await actions.check({ path: '~/notes.md', line: 7 }, '/tmp')
    expect(menu?.menu.map(({ label }) => label)).toEqual([
      'Open in tab',
      'Open in default app',
      'Open with…',
      'Show in File Manager',
    ])
    menu?.menu[0]?.run?.()
    expect(openLoose).toHaveBeenLastCalledWith('t', 7, undefined)
    const pdf = await actions.check({ path: '~/report.pdf' }, '/tmp')
    expect(pdf?.menu.map(({ label }) => label)).not.toContain('Open in tab')
  })

  it('makes no link with no locate or with an error', async () => {
    expect(
      await host().actions.check({ path: '~/repo/src/a.rs' }, '/tmp'),
    ).toBeUndefined()
    const failing = host(() => Promise.reject(new Error('stopped')))
    expect(
      await failing.actions.check({ path: '~/repo/src/a.rs' }, '/tmp'),
    ).toBeUndefined()
  })
})

// The menu of a link opens a file or a folder of the engine computer in
// another app (docs/architecture/files.md, "External apps and file managers").
describe('the menu of a file link', () => {
  const external = vi.fn()
  const local = { external, platform: 'windows' } as const

  it('has the default app, the chooser and the file manager for a file', () => {
    const labels = (platform: 'windows' | 'macos' | 'linux') =>
      linkMenu('file', { token: 't' }, { external, platform }).map(
        (item) => item.label,
      )
    expect(labels('windows')).toEqual([
      'Open in default app',
      'Open with…',
      'Show in File Explorer',
    ])
    expect(labels('macos')).toEqual([
      'Open in default app',
      'Open with',
      'Reveal in Finder',
    ])
    expect(labels('linux')).toEqual([
      'Open in default app',
      'Open with…',
      'Show in File Manager',
    ])
  })

  it('lists and opens an app with the same loose token', async () => {
    const apps = vi.fn().mockResolvedValue([{ name: 'Notes', app: 'notes' }])
    const item = linkMenu(
      'file',
      { token: 'test' },
      { platform: 'macos', external, apps },
    )[1]
    expect(apps).not.toHaveBeenCalled()
    const choices = await item.chooser?.load()
    expect(apps).toHaveBeenCalledWith({ token: 'test' })
    choices?.[0].run()
    expect(external).toHaveBeenLastCalledWith(
      { token: 'test' },
      { openWithApp: { app: 'notes' } },
    )
  })

  it('has only the file manager for a folder', () => {
    const items = linkMenu('folder', { worktree: '/w', path: 'src' }, local)
    expect(items.map((item) => item.label)).toEqual(['Show in File Explorer'])
    items[0].run?.()
    expect(external).toHaveBeenLastCalledWith(
      { worktree: '/w', path: 'src' },
      'reveal',
    )
  })

  it('opens a copy of a file of another computer, and never a program or a folder', () => {
    const remote = { ...local, remote: true }
    const labels = (items: ReturnType<typeof linkMenu>) =>
      items.map((item) => item.label)
    // A copy has no file manager.
    expect(labels(linkMenu('file', { token: 't' }, remote))).toEqual([
      'Open in default app',
      'Open with…',
    ])
    expect(linkMenu('file', { token: 't' }, remote, true)).toEqual([
      { label: 'Programs from another computer do not open here' },
    ])
    expect(linkMenu('folder', { worktree: '/w', path: 'src' }, remote)).toEqual(
      [{ label: 'This folder is on another computer' }],
    )
    expect(linkMenu('file', { token: 't' }, { platform: 'linux' })).toEqual([])
  })

  it('offers the Mac and Linux chooser for the checked remote target only', async () => {
    for (const platform of ['macos', 'linux'] as const) {
      const target = { token: 'remote-token' }
      const apps = vi
        .fn()
        .mockResolvedValue(
          platform === 'macos' ? [{ name: 'Notes', app: 'notes' }] : [],
        )
      const items = linkMenu('file', target, {
        platform,
        apps,
        external,
        remote: true,
      })
      expect(items.map((item) => item.label)).toEqual([
        'Open in default app',
        platform === 'macos' ? 'Open with' : 'Open with…',
      ])
      expect(apps).not.toHaveBeenCalled()
      const choices = await items[1].chooser?.load()
      expect(apps).toHaveBeenCalledWith(target)
      if (platform === 'macos') choices?.[0].run()
      else items[1].run?.()
      expect(external).toHaveBeenLastCalledWith(
        target,
        platform === 'macos' ? { openWithApp: { app: 'notes' } } : 'openWith',
      )
    }
  })

  it('asks the app core whether a link of another computer is a program', async () => {
    // The app core reads the name and the first bytes of the file.
    const classify = vi.fn((target: ExternalTarget) =>
      Promise.resolve(
        'token' in target && target.token.endsWith('.exe')
          ? 'executable'
          : 'other',
      ),
    ) as (target: ExternalTarget) => Promise<RemoteFileClass>
    const locate = (path: string) =>
      Promise.resolve<Location>({
        kind: 'loose',
        token: path,
        name: path.split('/').pop() ?? '',
      })
    const host = {
      worktrees: ['/repo'],
      listDirectory: () => Promise.resolve([]),
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse: vi.fn(),
      locate,
      ...local,
      remote: true,
    }
    const labels = async (path: string, extra = {}) =>
      (
        await terminalFileLinks({ ...host, ...extra }).check({ path }, '/repo')
      )?.menu.map((item) => item.label)
    expect(await labels('/home/me/report.pdf.exe', { classify })).toEqual([
      'Programs from another computer do not open here',
    ])
    expect(await labels('/home/me/report.pdf', { classify })).toEqual([
      'Open in default app',
      'Open with…',
    ])
    // A host that cannot tell the class opens no file of another computer.
    expect(await labels('/home/me/report.pdf')).toEqual([
      'Programs from another computer do not open here',
    ])
    const failing = () => Promise.reject(new Error('no app core'))
    expect(await labels('/home/me/report.pdf', { classify: failing })).toEqual([
      'Programs from another computer do not open here',
    ])
  })

  it.each([
    [false, 'Right-click'],
    [true, 'Shift+right-click'],
  ] as const)(
    'reads mouse tracking (%s) when a home link reports how to open its menu',
    async (tracking, gesture) => {
      let current = !tracking
      const refuse = vi.fn()
      const actions = terminalFileLinks({
        ...local,
        worktrees: ['/repo'],
        listDirectory: () => Promise.resolve([]),
        locate: () =>
          Promise.resolve({ kind: 'loose', name: 'notes.md', token: 'n1' }),
        openFile: vi.fn(),
        showFolder: vi.fn(),
        refuse,
        tracksMouse: () => current,
      })
      actions.open({ path: '~/notes.md' }, '/repo')
      // The program can change mode while the engine looks up the file.
      current = tracking
      await vi.waitFor(() =>
        expect(refuse).toHaveBeenCalledWith(
          `~/notes.md is not in an open folder of the workspace. ${gesture} the link to open it in another app.`,
        ),
      )
    },
  )

  it('opens a file outside the worktrees by its token, and an absolute path finds it', async () => {
    const locate = vi.fn((path: string) =>
      Promise.resolve<Location>(
        path === '/home/me/notes.md'
          ? { kind: 'loose', token: 'n1', name: 'notes.md' }
          : { kind: 'none' },
      ),
    )
    const refuse = vi.fn()
    const actions = terminalFileLinks({
      worktrees: ['/repo'],
      listDirectory: () => Promise.resolve([]),
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse,
      locate,
      ...local,
    })
    const link = await actions.check({ path: '/home/me/notes.md' }, '/repo')
    expect(link?.menu.map((item) => item.label)).toEqual([
      'Open in default app',
      'Open with…',
      'Show in File Explorer',
    ])
    link?.menu[1].run?.()
    expect(external).toHaveBeenLastCalledWith({ token: 'n1' }, 'openWith')
    expect(await actions.check({ path: '/etc/gone' }, '/repo')).toBeUndefined()
    // A share of another computer can keep the engine waiting.
    locate.mockClear()
    expect(
      await actions.check({ path: '\\\\server\\share\\a.md' }, '/repo'),
    ).toBeUndefined()
    expect(locate).not.toHaveBeenCalled()
    actions.open({ path: '/home/me/notes.md' }, '/repo')
    await vi.waitFor(() =>
      expect(refuse).toHaveBeenCalledWith(
        '/home/me/notes.md is not in an open folder of the workspace. Right-click the link to open it in another app.',
      ),
    )
  })
})
