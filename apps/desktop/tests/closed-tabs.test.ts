import { describe, expect, it } from 'vitest'
import {
  ClosedTabHistory,
  closedTab,
} from '../src/pages/workbench/model/closed-tabs.ts'

// Reopen closed tab (docs/architecture/workbench.md, "Tabs"): the tabs that
// the user closed in the workspace of the window, the last one first.

const editor = {
  anchor: 4,
  head: 9,
  top: 120,
  left: 0,
  history: '[]',
  draft: { text: 'edit', expected: '1' },
}

describe('a closed tab', () => {
  it('keeps the place in the file and the pin, and drops the unsaved text and the preview', () => {
    expect(
      closedTab(
        {
          kind: 'file',
          worktree: '/w',
          path: 'src/a.ts',
          preview: true,
          language: 'typescript',
        },
        editor,
        1,
        2,
      ),
    ).toEqual({
      tab: {
        kind: 'file',
        worktree: '/w',
        path: 'src/a.ts',
        language: 'typescript',
        editor: { anchor: 4, head: 9, top: 120, left: 0 },
      },
      group: 1,
      index: 2,
    })
    expect(
      closedTab(
        {
          kind: 'browser',
          browserId: 'b-1',
          url: 'https://example.com/',
          pinned: true,
        },
        undefined,
        0,
        0,
      )?.tab,
    ).toEqual({
      kind: 'browser',
      browserId: 'b-1',
      url: 'https://example.com/',
      pinned: true,
    })
  })

  it('does not come back for a terminal, an untitled tab, the Welcome tab or Settings', () => {
    expect(
      closedTab({ kind: 'terminal', sessionId: 's' }, undefined, 0, 0),
    ).toBeUndefined()
    expect(
      closedTab({ kind: 'untitled', name: 'Untitled-1' }, undefined, 0, 0),
    ).toBeUndefined()
    expect(closedTab({ kind: 'welcome' }, undefined, 0, 0)).toBeUndefined()
    expect(closedTab({ kind: 'settings' }, undefined, 0, 0)).toBeUndefined()
  })
})

const file = (path: string) =>
  closedTab({ kind: 'file', worktree: '/w', path }, undefined, 0, 0)!

describe('the closed tab history', () => {
  it('gives back the last closed tab first, and keeps at most 20', () => {
    const history = new ClosedTabHistory()
    history.use('/w')
    for (let index = 0; index < 25; index++) history.push(file(`${index}.ts`))
    expect(history.size()).toBe(20)
    expect(history.pop(() => true)?.tab).toMatchObject({ path: '24.ts' })
    expect(history.size()).toBe(19)
  })

  it('drops each later tab that cannot open again, such as a tab of a removed project', () => {
    const history = new ClosedTabHistory()
    history.push(file('a.ts'))
    history.push(
      closedTab(
        { kind: 'file', worktree: '/gone', path: 'b.ts' },
        undefined,
        0,
        0,
      )!,
    )
    expect(
      history.pop(
        (entry) => 'worktree' in entry.tab && entry.tab.worktree === '/w',
      )?.tab,
    ).toMatchObject({ path: 'a.ts' })
    expect(history.size()).toBe(0)
  })

  it('starts again for another workspace, and follows a move of a file', () => {
    const history = new ClosedTabHistory()
    history.use('/w')
    history.push(file('docs/a.md'))
    history.use('/w')
    expect(history.size()).toBe(1)
    history.move('/w', 'docs', 'notes')
    expect(history.pop(() => true)?.tab).toMatchObject({ path: 'notes/a.md' })
    history.push(file('b.ts'))
    history.use('/other')
    expect(history.size()).toBe(0)
  })
})
