import { describe, expect, it } from 'vitest'
import {
  captureTabs,
  looseTabOf,
  parseTabs,
  terminalsOf,
  type TabGroup,
} from '../src/pages/workbench/model/workspace-tabs.ts'

const welcome = { params: { kind: 'welcome' } }
const pager = { params: { kind: 'pager', pinned: true } }
const settings = { params: { kind: 'settings' } }
const readme = {
  params: { kind: 'file', worktree: '/code/app', path: 'README.md' },
}
const diff = {
  params: { kind: 'diff', worktree: '/code/app', path: 'src/a.ts' },
}
const shell = { params: { kind: 'terminal', sessionId: '5f0c2a9e41b7d386' } }
const page = {
  params: { kind: 'browser', browserId: 'b-1', url: 'https://example.com/' },
}

describe('the tabs of a workspace', () => {
  it('keeps the editor and the replaceable tab while showing Markdown in place', () => {
    const editor = { anchor: 7, head: 13, top: 92, left: 0 }
    const params = {
      ...readme.params,
      kind: 'preview',
      inPlace: true,
      preview: true,
      editor,
    }
    const pane = { params }
    const saved = captureTabs([{ panels: [pane, diff], activePanel: pane }])
    expect(parseTabs(saved)?.groups[0]).toEqual({
      tabs: [params, diff.params],
      active: 0,
    })
  })

  it('restores distinct working, staged and committed comparisons of the same file', () => {
    const reviews = ['working', 'staged', 'a'.repeat(40)].map((comparison) => ({
      params: { ...readme.params, kind: 'review', comparison },
    }))
    const snapshot = captureTabs([
      { panels: [readme, ...reviews], activePanel: reviews[1] },
    ])
    expect(parseTabs(snapshot)?.groups[0]).toEqual({
      tabs: [readme.params, ...reviews.map((review) => review.params)],
      active: 2,
    })
  })

  it('restores a viewer position and a language choice on their own tabs', () => {
    const viewer = { page: 2, zoom: 125, top: 158, left: 32 }
    const document = {
      params: { ...readme.params, path: 'report.pptx', viewer },
    }
    const editor = { params: { ...readme.params, language: 'Plain text' } }
    const snapshot = captureTabs([
      { panels: [document, editor], activePanel: document },
    ])
    expect(
      parseTabs(JSON.parse(JSON.stringify(snapshot)))?.groups[0]?.tabs,
    ).toEqual([document.params, editor.params])
  })

  it('keeps the tabs of each group in their order, with the active tab', () => {
    const groups: TabGroup[] = [
      { panels: [welcome, readme, shell], activePanel: shell },
      { panels: [diff, page], activePanel: diff },
    ]
    expect(captureTabs(groups)).toEqual({
      groups: [
        {
          tabs: [
            { kind: 'file', worktree: '/code/app', path: 'README.md' },
            { kind: 'terminal', sessionId: '5f0c2a9e41b7d386' },
          ],
          active: 1,
        },
        {
          tabs: [
            { kind: 'diff', worktree: '/code/app', path: 'src/a.ts' },
            { kind: 'browser', browserId: 'b-1', url: 'https://example.com/' },
          ],
          active: 0,
        },
      ],
    })
  })

  it('leaves out the tabs and the groups of no workspace', () => {
    const instruction = { params: { kind: 'file', path: '~/.codex/AGENTS.md' } }
    // A file outside the worktrees, whose token ends with the app.
    const outside = {
      params: {
        kind: 'file',
        path: '/etc/hosts',
        loose: 't1',
        editor: {
          anchor: 0,
          head: 0,
          top: 0,
          left: 0,
          draft: { text: 'secret', expected: 'v1' },
        },
      },
    }
    const groups: TabGroup[] = [
      {
        panels: [welcome, settings, pager, instruction],
        activePanel: instruction,
      },
      { panels: [readme, instruction, outside], activePanel: outside },
    ]
    expect(captureTabs(groups)).toEqual({
      groups: [
        { tabs: [{ kind: 'file', worktree: '/code/app', path: 'README.md' }] },
      ],
    })
    expect(looseTabOf(outside.params)).toEqual({
      kind: 'file',
      path: '/etc/hosts',
      loose: 't1',
    })
    expect(looseTabOf(instruction.params)).toBeUndefined()
    expect(looseTabOf(readme.params)).toBeUndefined()
  })

  it('reads back a state that it wrote, and no other value', () => {
    const state = captureTabs([
      { panels: [readme, shell], activePanel: readme },
    ])
    expect(parseTabs(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(parseTabs(undefined)).toBeUndefined()
    expect(
      parseTabs({ groups: [{ tabs: [{ kind: 'welcome' }] }] }),
    ).toBeUndefined()
    expect(parseTabs({ layout: {} })).toBeUndefined()
  })

  it('keeps the preview tab of a group, and only one with no draft', () => {
    const preview = { params: { ...readme.params, preview: true } }
    const other = {
      params: { ...readme.params, path: 'notes.md', preview: true },
    }
    const drafted = {
      params: {
        ...readme.params,
        path: 'draft.md',
        preview: true,
        editor: {
          ...{ anchor: 0, head: 0, top: 0, left: 0 },
          draft: { text: 'edited', expected: 'v1' },
        },
      },
    }
    const snapshot = captureTabs([
      { panels: [readme, drafted, preview], activePanel: preview },
      { panels: [{ params: { ...diff.params, preview: true } }] },
    ])
    expect(snapshot.groups.map((group) => group.tabs)).toEqual([
      [
        readme.params,
        { ...drafted.params, preview: undefined },
        { ...readme.params, preview: true },
      ].map((tab) => JSON.parse(JSON.stringify(tab)) as unknown),
      [diff.params],
    ])
    // A state that another writer gave two preview tabs in one group keeps
    // the first one.
    const kept = parseTabs({
      groups: [{ tabs: [preview.params, other.params], active: 0 }],
    })
    expect(kept?.groups[0]?.tabs).toEqual([
      preview.params,
      { kind: 'file', worktree: '/code/app', path: 'notes.md' },
    ])
    expect(parseTabs(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  })

  it('keeps a preview review of changes, and no preview flag on a pinned review', () => {
    const review = {
      params: {
        ...readme.params,
        kind: 'review',
        comparison: 'working',
        preview: true,
      },
    }
    const pinned = {
      params: { ...review.params, comparison: 'staged', pinned: true },
    }
    const snapshot = captureTabs([
      { panels: [pinned, review], activePanel: review },
    ])
    expect(snapshot.groups[0]?.tabs).toEqual([
      {
        kind: 'review',
        worktree: '/code/app',
        path: readme.params.path,
        comparison: 'staged',
        pinned: true,
      },
      {
        kind: 'review',
        worktree: '/code/app',
        path: readme.params.path,
        comparison: 'working',
        preview: true,
      },
    ])
    expect(parseTabs(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  })

  it('keeps the pinned tabs of a group first, with no preview among them', () => {
    const pin = <T extends { params: object }>(tab: T) => ({
      params: { ...tab.params, pinned: true },
    })
    const snapshot = captureTabs([
      { panels: [pin(shell), pin(page), readme], activePanel: readme },
    ])
    expect(snapshot.groups[0]).toEqual({
      tabs: [
        { kind: 'terminal', sessionId: shell.params.sessionId, pinned: true },
        { ...page.params, pinned: true },
        readme.params,
      ],
      active: 2,
    })
    // A state of another writer: the pinned tabs move first, and the active
    // tab stays the same tab.
    const kept = parseTabs({
      groups: [
        {
          tabs: [
            readme.params,
            { ...diff.params, pinned: true, preview: true },
          ],
          active: 0,
        },
      ],
    })
    expect(kept?.groups[0]).toEqual({
      tabs: [{ ...diff.params, pinned: true }, readme.params],
      active: 1,
    })
  })

  it('keeps an untitled tab with its draft apart from the other tabs, and no other name', () => {
    const editor = {
      anchor: 5,
      head: 5,
      top: 0,
      left: 0,
      draft: { text: 'notes', expected: 'untitled' },
    }
    const untitled = {
      params: { kind: 'untitled', name: 'Untitled-2', editor, pinned: true },
    }
    const other = { params: { kind: 'untitled', name: 'Untitled-1' } }
    const state = captureTabs([
      { panels: [untitled, readme, other, shell], activePanel: untitled },
      { panels: [other], activePanel: other },
      { panels: [readme, other], activePanel: readme },
    ])
    // An app of an earlier version skips the field `untitled`, and keeps the
    // other tabs with their drafts.
    expect(state.groups).toEqual([
      {
        tabs: [readme.params, shell.params],
        untitled: [
          { index: 0, name: 'Untitled-2', editor, pinned: true, active: true },
          { index: 2, name: 'Untitled-1' },
        ],
      },
      { tabs: [], untitled: [{ index: 0, name: 'Untitled-1', active: true }] },
      {
        tabs: [readme.params],
        untitled: [{ index: 1, name: 'Untitled-1' }],
        active: 0,
      },
    ])
    const kept = parseTabs(JSON.parse(JSON.stringify(state)))
    expect(kept?.groups).toEqual([
      {
        tabs: [
          { kind: 'untitled', name: 'Untitled-2', editor, pinned: true },
          readme.params,
          { kind: 'untitled', name: 'Untitled-1' },
          shell.params,
        ],
        active: 0,
      },
      { tabs: [{ kind: 'untitled', name: 'Untitled-1' }], active: 0 },
      {
        tabs: [readme.params, { kind: 'untitled', name: 'Untitled-1' }],
        active: 0,
      },
    ])
    // A parsed state, with the untitled tabs among the others, parses again.
    expect(parseTabs(kept)).toEqual(kept)
    expect(terminalsOf(state)).toEqual(['5f0c2a9e41b7d386'])

    const named = { params: { kind: 'untitled', name: '../a.txt' } }
    expect(captureTabs([{ panels: [named] }])).toEqual({ groups: [] })
    expect(
      parseTabs({
        groups: [{ tabs: [], untitled: [{ index: 0, name: 'a' }] }],
      }),
    ).toBeUndefined()
  })

  it('names the terminal sessions of a state', () => {
    const state = captureTabs([
      { panels: [readme, shell], activePanel: readme },
    ])
    expect(terminalsOf(state)).toEqual(['5f0c2a9e41b7d386'])
    expect(terminalsOf('not a state')).toEqual([])
  })
})
