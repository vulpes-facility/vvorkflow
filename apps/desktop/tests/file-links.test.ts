import { describe, expect, it, vi } from 'vitest'
import type {
  ExternalTarget,
  LinkPaths,
  LocateLinks,
  Location,
  RemoteFileClass,
} from '../src/shared/api'
import {
  linkMenu,
  openDocumentLink,
  opensInDefaultApp,
  terminalFileLinks,
} from '../src/pages/workbench/model/file-links'

const none: Location = { kind: 'none' }

/** An engine that answers each path as `answers` tells, and else no link. */
const engine = (answers: Record<string, Location>) =>
  vi.fn<LocateLinks>(async ({ paths }) =>
    paths.map((path) => answers[path] ?? none),
  )

const entry = (
  path: string,
  kind: 'file' | 'folder' = 'file',
  worktree = '/repo',
): Location => ({ kind: 'worktree', worktree, path, entry: kind })

/** What a click and a hover do with a path that the engine found. */
describe('the file links of a terminal', () => {
  const answers: Record<string, Location> = {
    'src/main.rs': entry('src/Main.rs'),
    src: entry('src', 'folder'),
    '~/notes.md': { kind: 'loose', token: 't', name: 'notes.md' },
    '~/report.pdf': { kind: 'loose', token: 'p', name: 'report.pdf' },
    'src/gone.rs': { kind: 'missing', worktree: '/repo', path: 'src/gone.rs' },
  }
  function host(locate: LocateLinks = engine(answers), more = {}) {
    const calls = { openFile: vi.fn(), showFolder: vi.fn(), refuse: vi.fn() }
    const files = {
      worktrees: ['/repo'],
      locate,
      platform: 'linux' as const,
      ...calls,
      ...more,
    }
    return { files, actions: terminalFileLinks(files, 'session'), ...calls }
  }

  it('asks the engine once for the paths of a line, and links only what it finds', async () => {
    const locate = engine(answers)
    const { actions } = host(locate)
    const paths = ['src/main.rs', 'src', '~/notes.md', 'src/gone.rs', '/gone']
    const found = await actions.check(
      paths.map((path) => ({ path })),
      { reported: '/repo/apps', started: '/repo' },
    )
    expect(found.map(Boolean)).toEqual([true, true, true, false, false])
    expect(locate.mock.calls).toEqual([
      [
        {
          base: {
            kind: 'terminal',
            session: 'session',
            reported: '/repo/apps',
            started: '/repo',
          },
          paths,
          worktrees: ['/repo'],
          outside: true,
        } satisfies LinkPaths,
      ],
    ])
  })

  it('opens the entry that the engine finds at its line, and shows a folder', async () => {
    const { actions, openFile, showFolder } = host()
    actions.open({ path: 'src/main.rs', line: 12, column: 5 }, {})
    actions.open({ path: 'src' }, {})
    await vi.waitFor(() => {
      expect(openFile).toHaveBeenCalledWith('/repo', 'src/Main.rs', 12, 5)
      expect(showFolder).toHaveBeenCalledWith('/repo', 'src')
    })
  })

  it('tells why a link opens nothing', async () => {
    const { actions, refuse, openFile } = host()
    for (const path of ['src/gone.rs', '/etc/gone', '~/notes.md'])
      actions.open({ path }, {})
    await vi.waitFor(() =>
      expect(refuse.mock.calls).toEqual([
        ['Terminal', 'src/gone.rs does not exist.'],
        [
          'Terminal',
          '/etc/gone does not exist on the engine computer, or this window cannot open it.',
        ],
        ['Terminal', '~/notes.md is not in an open folder of the workspace.'],
      ]),
    )
    expect(openFile).not.toHaveBeenCalled()
  })

  it('keeps the answers of the other paths when one is late, which a click tells', async () => {
    const { actions, refuse } = host(
      engine({ ...answers, 'src/slow.rs': { kind: 'late' } }),
    )
    const paths = ['src/slow.rs', 'src/main.rs', '/gone']
    const found = await actions.check(
      paths.map((path) => ({ path })),
      {},
    )
    expect(found).toEqual([null, { menu: [] }, undefined])
    actions.open({ path: 'src/slow.rs' }, {})
    await vi.waitFor(() =>
      expect(refuse).toHaveBeenCalledWith(
        'Terminal',
        'The search for src/slow.rs took too long.',
      ),
    )
  })

  it('tells the error of the engine after a click, and gives it to a check', async () => {
    const stopped = () => Promise.reject(new Error('The engine stopped.'))
    const { actions, refuse } = host(stopped)
    await expect(actions.check([{ path: 'src' }], {})).rejects.toThrow()
    actions.open({ path: 'src' }, {})
    await vi.waitFor(() =>
      expect(refuse).toHaveBeenCalledWith('Terminal', 'The engine stopped.'),
    )
  })

  // A file outside the worktrees opens in a tab (docs/architecture/files.md,
  // "Files outside the worktrees"); a PDF or an Office document keeps the
  // notice.
  it('opens a file outside the worktrees in a tab, by Ctrl+click and by its menu', async () => {
    const openLoose = vi.fn()
    const { actions, refuse } = host(engine(answers), {
      openLoose,
      external: vi.fn(),
    })
    actions.open({ path: '~/notes.md', line: 3, column: 2 }, {})
    actions.open({ path: '~/report.pdf' }, {})
    await vi.waitFor(() => {
      expect(openLoose.mock.calls).toEqual([['t', 3, 2]])
      expect(refuse.mock.calls).toEqual([
        [
          'Terminal',
          '~/report.pdf is not in an open folder of the workspace. Right-click the link to open it in another app.',
        ],
      ])
    })
    const [notes, pdf] = await actions.check(
      [{ path: '~/notes.md', line: 7 }, { path: '~/report.pdf' }],
      {},
    )
    expect(notes?.menu.map(({ label }) => label)).toEqual([
      'Open in tab',
      'Open in default app',
      'Open with…',
      'Show in File Manager',
    ])
    notes?.menu[0]?.run?.()
    expect(openLoose).toHaveBeenLastCalledWith('t', 7, undefined)
    expect(pdf?.menu.map(({ label }) => label)).not.toContain('Open in tab')
  })

  it('opens the path of a Markdown link from its document, and never in a default app', async () => {
    const locate = engine({ '../src/page.html': entry('src/page.html') })
    const external = vi.fn()
    const { files, openFile, refuse } = host(locate, {
      external,
      defaultAppExtensions: ['html'],
    })
    const document = { worktree: '/repo', path: 'docs/guide.md' }
    openDocumentLink(files, document, '../src/page.html')
    openDocumentLink(files, document, 'gone.md')
    await vi.waitFor(() => {
      expect(openFile.mock.calls).toEqual([
        ['/repo', 'src/page.html', undefined, undefined],
      ])
      expect(refuse).toHaveBeenCalledWith(
        'Files',
        'gone.md does not exist on the engine computer, or this window cannot open it.',
      )
    })
    expect(external).not.toHaveBeenCalled()
    expect(locate).toHaveBeenCalledWith({
      base: { kind: 'document', ...document },
      paths: ['../src/page.html'],
      worktrees: ['/repo'],
      outside: true,
    })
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
      locate: engine({
        [name]: entry(name),
        [`/tmp/${name}`]: { kind: 'loose', token: 'outside', name },
      }),
      platform: 'linux',
      defaultAppExtensions: ['html', 'htm', 'exe', 'lnk'],
      showFolder: vi.fn(),
      external,
      classify,
      refuse,
      openFile,
      remote,
      openLoose,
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
      const [menu] = await actions.check([target], {})
      expect(menu?.menu[0]?.label).toBe('Open in tab')
      classify.mockClear()
      actions.open(target, {})
      const opened = { worktree: '/repo', path: target.path }
      await vi.waitFor(() =>
        expect(external).toHaveBeenCalledWith(opened, 'open'),
      )
      expect(classify).toHaveBeenCalledWith(opened)
      expect(openFile).not.toHaveBeenCalled()
      menu?.menu[0]?.run?.()
      expect(openFile).toHaveBeenCalledWith('/repo', target.path, 3, 5)
    },
  )

  it.each([false, true])(
    'uses the loose token and offers a tab (remote %s)',
    async (remote) => {
      const { actions, external, classify, openLoose } = links(
        'report.htm',
        remote,
      )
      const target = { path: '/tmp/report.htm', line: 4 }
      actions.open(target, {})
      await vi.waitFor(() =>
        expect(external).toHaveBeenCalledWith({ token: 'outside' }, 'open'),
      )
      expect(classify).toHaveBeenCalledWith({ token: 'outside' })
      expect(openLoose).not.toHaveBeenCalled()
      const [menu] = await actions.check([target], {})
      expect(menu?.menu[0]?.label).toBe('Open in tab')
      menu?.menu[0]?.run?.()
      expect(openLoose).toHaveBeenCalledWith('outside', 4, undefined)
    },
  )

  it.each(['app.EXE', 'shortcut.lnk', 'script.html'])(
    'refuses %s even when its extension is selected',
    async (name) => {
      const { actions, external, refuse, classify, openFile } = links(name)
      classify.mockResolvedValue('executable')
      actions.open({ path: name }, {})
      await vi.waitFor(() =>
        expect(refuse).toHaveBeenCalledWith(
          'Terminal',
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
    await actions.check([target], {})
    classify.mockRejectedValue(new Error('Unavailable'))
    actions.open(target, {})
    await vi.waitFor(() => expect(refuse).toHaveBeenCalledOnce())
    expect(external).not.toHaveBeenCalled()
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
    const locate: LocateLinks = async ({ paths }) =>
      paths.map((path) => ({
        kind: 'loose',
        token: path,
        name: path.split('/').pop() ?? '',
      }))
    const host = {
      worktrees: ['/repo'],
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse: vi.fn(),
      locate,
      ...local,
      remote: true,
    }
    const labels = async (path: string, extra = {}) =>
      (
        await terminalFileLinks({ ...host, ...extra }).check([{ path }], {})
      )[0]?.menu.map((item) => item.label)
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
      const actions = terminalFileLinks(
        {
          ...local,
          worktrees: ['/repo'],
          locate: engine({
            '~/notes.md': { kind: 'loose', name: 'notes.md', token: 'n1' },
          }),
          openFile: vi.fn(),
          showFolder: vi.fn(),
          refuse,
        },
        'session',
        () => current,
      )
      actions.open({ path: '~/notes.md' }, {})
      // The program can change mode while the engine looks up the file.
      current = tracking
      await vi.waitFor(() =>
        expect(refuse).toHaveBeenCalledWith(
          'Terminal',
          `~/notes.md is not in an open folder of the workspace. ${gesture} the link to open it in another app.`,
        ),
      )
    },
  )

  it('opens a file outside the worktrees in another app by its token', async () => {
    const actions = terminalFileLinks({
      worktrees: ['/repo'],
      locate: engine({
        '/home/me/notes.md': { kind: 'loose', token: 'n1', name: 'notes.md' },
      }),
      openFile: vi.fn(),
      showFolder: vi.fn(),
      refuse: vi.fn(),
      ...local,
    })
    const [link] = await actions.check([{ path: '/home/me/notes.md' }], {})
    expect(link?.menu.map((item) => item.label)).toEqual([
      'Open in default app',
      'Open with…',
      'Show in File Explorer',
    ])
    link?.menu[1].run?.()
    expect(external).toHaveBeenLastCalledWith({ token: 'n1' }, 'openWith')
  })
})
