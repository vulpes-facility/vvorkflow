import { describe, expect, it, vi } from 'vitest'
import {
  commandTable,
  menuEntries,
  type ActiveTab,
  type CommandContext,
  type EditorGroups,
} from '../src/pages/workbench/model/command-table.ts'
import type { CommandEntry } from '../src/pages/workbench/model/menus.ts'
import type { RecentChoice } from '../src/pages/workbench/model/recent-menu.ts'
import type { WorkspaceGroup } from '../src/pages/workbench/model/workspace-list.ts'

/** A window with no tab, no workspace list, and only the commands that need no port. */
function context(change: Partial<CommandContext> = {}): CommandContext {
  return {
    platform: 'windows',
    recent: [],
    openRecent: vi.fn(),
    window: {
      newTextFile: vi.fn(),
      keyboardShortcuts: vi.fn(),
      palette: vi.fn(),
      showView: vi.fn(),
      toggleSideBar: vi.fn(),
      zoom: vi.fn(),
    },
    workspaces: { local: true },
    terminals: { profiles: [], hidden: [], show: vi.fn() },
    search: { text: false, replace: false, listFiles: false, show: vi.fn() },
    paths: { copyPath: vi.fn(), revealInExplorer: vi.fn() },
    closedTabs: 0,
    reopenClosedTab: vi.fn(),
    ...change,
  }
}

function tab(change: Partial<ActiveTab> = {}): ActiveTab {
  return {
    kind: 'file',
    instruction: false,
    review: false,
    preview: false,
    unsaved: false,
    splittable: true,
    edit: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    togglePreview: vi.fn(),
    splitPreview: vi.fn(),
    findInTerminal: vi.fn(),
    save: vi.fn(),
    close: vi.fn(),
    step: vi.fn(),
    keep: vi.fn(),
    togglePin: vi.fn(),
    closeTabs: vi.fn(),
    move: vi.fn(),
    split: vi.fn(),
    ...change,
  }
}

function groups(change: Partial<EditorGroups> = {}): EditorGroups {
  return {
    split: false,
    focus: vi.fn(),
    step: vi.fn(),
    resetSizes: vi.fn(),
    toggleSize: vi.fn(),
    ...change,
  }
}

const byId = (table: CommandEntry[]) =>
  new Map(table.map((entry) => [entry.id, entry]))
/** The ids of the commands that run now. */
const runnable = (table: CommandEntry[]) =>
  table.filter((entry) => entry.run).map((entry) => entry.id)
const run = (table: CommandEntry[], id: string) => {
  const entry = byId(table).get(id)
  expect(entry?.run, id).toBeDefined()
  entry?.run?.()
}

describe('the command table of the window', () => {
  it('runs only the commands that need no port and no tab in an empty window', () => {
    expect(runnable(commandTable(context()))).toEqual([
      'new-text-file',
      'show-explorer',
      'show-workspaces',
      'show-search',
      'show-source-control',
      'show-agents',
      'show-mail',
      'toggle-side-bar',
      'keyboard-shortcuts',
      'command-palette',
      'zoom-in',
      'zoom-out',
      'zoom-reset',
    ])
  })

  it('names each command and gives it its key on the platform, or the key of the user', () => {
    const windows = byId(commandTable(context()))
    expect(windows.get('go-back')).toMatchObject({
      name: 'Go back',
      shortcut: 'alt+ArrowLeft',
    })
    const mac = byId(commandTable(context({ platform: 'macos' })))
    expect(mac.get('go-back')?.shortcut).toBe('ctrl+-')
    const changed = byId(
      commandTable(context({ hotkeys: { 'command-palette': 'f1' } })),
    )
    expect(changed.get('command-palette')?.shortcut).toBe('f1')
  })

  it('keeps Close window on macOS and Exit on the other platforms', () => {
    const quit = vi.fn()
    const closeWindow = vi.fn()
    const window = { ...context().window, quit, closeWindow }
    const others = byId(commandTable(context({ window })))
    expect(others.has('close-window')).toBe(false)
    run([...others.values()], 'exit')
    expect(quit).toHaveBeenCalled()
    const mac = byId(commandTable(context({ platform: 'macos', window })))
    expect(mac.has('exit')).toBe(false)
    run([...mac.values()], 'close-window')
    expect(closeWindow).toHaveBeenCalled()
  })

  it('opens a recent workspace of another window, and none that this window shows', () => {
    const group: WorkspaceGroup = { engine: null, current: true, entries: [] }
    const choice = (id: string, window?: 'this' | 'other'): RecentChoice => ({
      id,
      name: id,
      group,
      entry: {
        key: id,
        name: id,
        path: '/' + id,
        file: false,
        terminals: 0,
        window,
      },
    })
    const here = choice('open-recent:0', 'this')
    const there = choice('open-recent:1', 'other')
    const openRecent = vi.fn()
    const table = commandTable(context({ recent: [here, there], openRecent }))
    expect(table.slice(0, 2)).toMatchObject([
      { id: here.id, menuOnly: true, run: undefined },
      { id: there.id, menuOnly: true },
    ])
    run(table, there.id)
    expect(openRecent).toHaveBeenCalledWith(there)
  })

  it('opens a folder of the remote engine in its window, and a local folder or workspace only in a local window', () => {
    const openFolder = vi.fn()
    const openWorkspace = vi.fn()
    const pickFolder = vi.fn()
    const local = commandTable(
      context({ workspaces: { local: true, openFolder, openWorkspace } }),
    )
    run(local, 'open-folder')
    expect(openFolder).toHaveBeenCalled()
    expect(runnable(local)).toContain('open-workspace')
    const remote = commandTable(
      context({
        workspaces: {
          local: false,
          remote: { pickFolder },
          openFolder,
          openWorkspace,
        },
      }),
    )
    run(remote, 'open-folder')
    expect(pickFolder).toHaveBeenCalled()
    expect(runnable(remote)).not.toContain('open-workspace')
    // A remote engine with no folder source, or with no group yet, opens none.
    const loading = commandTable(
      context({ workspaces: { local: false, openFolder, openWorkspace } }),
    )
    expect(runnable(loading)).not.toContain('open-folder')
    const noSource = commandTable(
      context({ workspaces: { local: false, remote: {}, openFolder } }),
    )
    expect(runnable(noSource)).not.toContain('open-folder')
  })

  it('lists a command for each profile only with more than one, and one for each terminal with no tab', () => {
    const openWith = vi.fn()
    const show = vi.fn()
    const one = commandTable(
      context({
        terminals: { profiles: ['pwsh'], hidden: [], openWith, show },
      }),
    )
    expect(one.some((entry) => entry.id.startsWith('new-terminal-'))).toBe(
      false,
    )
    const session = { id: 's1', title: 'claude', subscribe: () => () => {} }
    const two = commandTable(
      context({
        terminals: {
          profiles: ['pwsh', 'cmd'],
          hidden: [session],
          openWith,
          show,
        },
      }),
    )
    expect(byId(two).get('new-terminal-cmd')?.name).toBe('New terminal: cmd')
    run(two, 'new-terminal-cmd')
    expect(openWith).toHaveBeenCalledWith('cmd')
    expect(byId(two).get('show-terminal-s1')?.name).toBe(
      'Show terminal: claude',
    )
    run(two, 'show-terminal-s1')
    expect(show).toHaveBeenCalledWith(session)
  })

  it('shows Search through its own action, and the other views by their id', () => {
    const views = context()
    const table = commandTable(views)
    run(table, 'show-search')
    expect(views.search.show).toHaveBeenCalledWith({})
    expect(views.window.showView).not.toHaveBeenCalled()
    run(table, 'show-explorer')
    expect(views.window.showView).toHaveBeenCalledWith('explorer')
  })

  it('replaces in files only when Search reads the text and can replace', () => {
    const show = vi.fn()
    const search = { text: true, replace: false, listFiles: true, show }
    const readOnly = commandTable(context({ search }))
    expect(runnable(readOnly)).toContain('clear-search-results')
    expect(runnable(readOnly)).toContain('quick-open')
    expect(runnable(readOnly)).not.toContain('replace-in-files')
    const table = commandTable(
      context({ search: { ...search, replace: true } }),
    )
    run(table, 'replace-in-files')
    expect(show).toHaveBeenCalledWith({ replace: true })
  })

  it('gives a text file the commands of the editor, a diff its find and replace, and a terminal its find', () => {
    const edit = vi.fn()
    const findInTerminal = vi.fn()
    const text = commandTable(context({ tab: tab({ code: 'file', edit }) }))
    for (const id of [
      'go-to-line',
      'line-history',
      'find',
      'replace',
      'toggle-word-wrap',
      'language-mode',
    ])
      expect(runnable(text)).toContain(id)
    run(text, 'go-to-line')
    expect(edit).toHaveBeenCalledWith('go-to-line')
    const diff = runnable(commandTable(context({ tab: tab({ code: 'diff' }) })))
    expect(diff).toContain('replace')
    expect(diff).not.toContain('go-to-line')
    const instruction = runnable(
      commandTable(context({ tab: tab({ instruction: true }) })),
    )
    expect(instruction).toContain('go-to-line')
    expect(instruction).toContain('find')
    expect(instruction).not.toContain('replace')
    const readOnly = runnable(
      commandTable(context({ tab: tab({ code: 'file', readOnly: true }) })),
    )
    expect(readOnly).toContain('find')
    expect(readOnly).not.toContain('replace')
    const untitled = runnable(
      commandTable(context({ tab: tab({ kind: 'untitled' }) })),
    )
    expect(untitled).toContain('go-to-line')
    expect(untitled).not.toContain('find')
    const review = runnable(
      commandTable(context({ tab: tab({ kind: 'review', review: true }) })),
    )
    expect(review).toEqual(expect.arrayContaining(['toggle-word-wrap']))
    expect(review).not.toContain('find')
    const terminal = commandTable(
      context({ tab: tab({ kind: 'terminal', findInTerminal }) }),
    )
    run(terminal, 'find')
    expect(findInTerminal).toHaveBeenCalled()
    expect(runnable(terminal)).not.toContain('terminal-clear')
    const clearTerminal = vi.fn()
    expect(
      runnable(
        commandTable(
          context({ tab: tab({ kind: 'terminal', clearTerminal }) }),
        ),
      ),
    ).toContain('terminal-clear')
  })

  it('splits the Markdown preview only from the text of the file', () => {
    const text = runnable(
      commandTable(context({ tab: tab({ markdown: 'file' }) })),
    )
    expect(text).toEqual(
      expect.arrayContaining(['markdown-preview', 'markdown-split']),
    )
    const preview = runnable(
      commandTable(
        context({ tab: tab({ kind: 'preview', markdown: 'preview' }) }),
      ),
    )
    expect(preview).toContain('markdown-preview')
    expect(preview).not.toContain('markdown-split')
  })

  it('saves only unsaved edits, keeps only a preview tab, and reopens only a closed tab', () => {
    const plain = runnable(commandTable(context({ tab: tab() })))
    expect(plain).not.toContain('save')
    expect(plain).not.toContain('keep-tab-open')
    expect(plain).not.toContain('reopen-closed-tab')
    expect(plain).toEqual(
      expect.arrayContaining([
        'close-tab',
        'next-tab',
        'previous-tab',
        'toggle-pin-tab',
        'close-other-tabs',
        'close-tabs-to-right',
        'close-saved-tabs',
        'close-all-tabs',
        'move-tab-left',
        'move-tab-right',
        'go-back',
        'go-forward',
      ]),
    )
    const closeTabs = vi.fn()
    const active = tab({ unsaved: true, preview: true, closeTabs })
    const table = commandTable(context({ tab: active, closedTabs: 2 }))
    expect(runnable(table)).toEqual(
      expect.arrayContaining(['save', 'keep-tab-open', 'reopen-closed-tab']),
    )
    run(table, 'close-tabs-to-right')
    expect(closeTabs).toHaveBeenCalledWith('right')
  })

  it('copies and reveals the path of a file of a worktree, and only copies the full path of another file', () => {
    const copyPath = vi.fn()
    const revealInOs = vi.fn()
    const paths = { copyPath, revealInExplorer: vi.fn(), revealInOs }
    const loose = runnable(
      commandTable(
        context({
          paths,
          tab: tab({ file: { worktree: undefined, path: '/a' } }),
        }),
      ),
    )
    expect(loose).toContain('copy-path')
    for (const id of [
      'copy-relative-path',
      'reveal-in-explorer',
      'reveal-in-os',
    ])
      expect(loose).not.toContain(id)
    const file = { worktree: '/w', path: 'src/a.ts' }
    const table = commandTable(context({ paths, tab: tab({ file }) }))
    run(table, 'copy-relative-path')
    expect(copyPath).toHaveBeenCalledWith(file, true)
    run(table, 'reveal-in-os')
    expect(revealInOs).toHaveBeenCalledWith('/w', 'src/a.ts')
  })

  it('splits a tab that can move, and sizes the groups only when the editor area has more than one', () => {
    const split = vi.fn()
    const one = runnable(
      commandTable(context({ tab: tab({ split }), groups: groups() })),
    )
    expect(one).toEqual(
      expect.arrayContaining([
        'split-editor-right',
        'focus-group-9',
        'focus-next-group',
      ]),
    )
    expect(one).not.toContain('reset-editor-group-sizes')
    expect(one).not.toContain('toggle-editor-group-size')
    const fixed = runnable(
      commandTable(
        context({ tab: tab({ splittable: false }), groups: groups() }),
      ),
    )
    expect(fixed).not.toContain('split-editor-right')
    const two = commandTable(
      context({ tab: tab({ split }), groups: groups({ split: true }) }),
    )
    expect(runnable(two)).toEqual(
      expect.arrayContaining([
        'reset-editor-group-sizes',
        'toggle-editor-group-size',
      ]),
    )
    run(two, 'split-editor-down')
    expect(split).toHaveBeenCalledWith('down')
  })
})

describe('the commands in the menus of the system', () => {
  const table: CommandEntry[] = [
    { id: 'command-palette', name: 'Palette', shortcut: 'cmd+shift+p' },
    { id: 'quick-open', name: 'Quick open', shortcut: 'cmd+k cmd+o' },
    { id: 'replace', name: 'Replace', shortcut: 'cmd+alt+f' },
    { id: 'terminal-clear', name: 'Clear terminal', shortcut: 'cmd+k' },
    { id: 'go-back', name: 'Back', shortcut: 'ctrl+-' },
  ]
  const shortcuts = (entries: CommandEntry[]) =>
    entries.map((entry) => entry.shortcut)

  it('keeps each key on Windows and Linux', () => {
    const focus = {
      recording: true,
      textField: true,
      terminal: true,
      editor: false,
    }
    expect(menuEntries('windows', table, focus)).toEqual(table)
  })

  it('shows no chord on macOS, and the keys of the editor and the terminal only with their focus', () => {
    expect(
      shortcuts(
        menuEntries('macos', table, {
          recording: false,
          textField: false,
          terminal: false,
          editor: false,
        }),
      ),
    ).toEqual(['cmd+shift+p', undefined, undefined, undefined, 'ctrl+-'])
    expect(
      shortcuts(
        menuEntries('macos', table, {
          recording: false,
          textField: false,
          terminal: true,
          editor: false,
        }),
      ),
    ).toEqual(['cmd+shift+p', undefined, undefined, 'cmd+k', undefined])
    expect(
      shortcuts(
        menuEntries('macos', table, {
          recording: false,
          textField: false,
          terminal: false,
          editor: true,
        }),
      ),
    ).toEqual(['cmd+shift+p', undefined, 'cmd+alt+f', undefined, 'ctrl+-'])
  })

  it('leaves the Markdown key to text fields and selection paste to a focused terminal on macOS', () => {
    const file = context({ platform: 'macos', tab: tab({ markdown: 'file' }) })
    const entries = commandTable(file)
    const focus = {
      recording: false,
      textField: false,
      terminal: false,
      editor: false,
    }
    const key = (change: Partial<typeof focus>) =>
      byId(menuEntries('macos', entries, { ...focus, ...change })).get(
        'markdown-preview',
      )?.shortcut
    expect(key({ editor: true })).toBe('mod+shift+v')
    expect(key({})).toBe('mod+shift+v')
    expect(key({ textField: true })).toBeUndefined()
    expect(key({ editor: true, textField: true })).toBeUndefined()
    expect(key({ terminal: true })).toBeUndefined()

    // A user could already have assigned this key to another menu item.
    const custom = commandTable({
      ...file,
      hotkeys: { 'go-back': 'mod+shift+v' },
    })
    const menu = byId(
      menuEntries('macos', custom, { ...focus, terminal: true }),
    )
    expect(byId(custom).get('go-back')?.shortcut).toBe('mod+shift+v')
    expect(menu.get('go-back')?.shortcut).toBeUndefined()
  })

  it('shows no key on macOS while the user records a key', () => {
    expect(
      shortcuts(
        menuEntries('macos', table, {
          recording: true,
          textField: false,
          terminal: false,
          editor: true,
        }),
      ).every((shortcut) => shortcut === undefined),
    ).toBe(true)
  })
})
