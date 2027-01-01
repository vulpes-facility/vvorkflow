import { describe, expect, it } from 'vitest'
import { restoreDrafts } from '../src/pages/workbench/model/workspace-drafts'
import {
  captureTabs,
  parseTabs,
  type WorkspaceTab,
} from '../src/pages/workbench/model/workspace-tabs'
import { WorkspaceJournal } from '../src/pages/workbench/model/workspace-journal'

const roots = new Set(['/one', '/two'])
const file = { kind: 'file' as const, path: 'note.md', worktree: '/one' }
const preview = { ...file, preview: true }
const review = (entry: WorkspaceTab) => ({ ...entry, reviewOnly: true })
const draft = (text: string, expected = 'v1') => ({
  ...file,
  editor: {
    draft: { text, expected },
    anchor: 1,
    head: 2,
    left: 3,
    top: 4,
    history: 'saved history',
  },
})

describe('drafts after the folder returns', () => {
  it.each(['kept\r\n', ''])(
    'restores %j into a clean preview and every editable pane',
    (text) => {
      const edit = draft(text)
      const pinned = { ...file, pinned: true }
      const diff = { ...file, kind: 'diff' as const }
      const markdown = { ...file, kind: 'preview' as const }
      const other = { ...preview, worktree: '/two' }
      const groups = [
        { tabs: [preview, markdown, other], active: 0 },
        { tabs: [pinned, diff], active: 1 },
      ]
      const result = restoreDrafts(groups, [edit], roots)
      expect(result).toEqual({
        groups: [
          { tabs: [edit, markdown, other], active: 0 },
          {
            tabs: [
              { ...pinned, editor: edit.editor },
              { ...diff, editor: edit.editor },
            ],
            active: 1,
          },
        ],
        unavailable: [],
      })
    },
  )

  it('uses the saved edit independently of pane order and leaves different edits for review', () => {
    const edit = draft('new')
    const older = draft('old')
    const changedBase = draft('new', 'v2')
    const missing = { ...edit, worktree: '/still-gone' }
    for (const order of [
      [edit, preview],
      [preview, edit],
    ]) {
      const restored = restoreDrafts(
        order.map((tab) => ({ tabs: [tab] })),
        [older, changedBase, edit, missing],
        roots,
      )
      expect(restored.groups).toEqual([{ tabs: [edit] }, { tabs: [edit] }])
      expect(restored.unavailable).toEqual([
        review(older),
        review(changedBase),
        missing,
      ])
      const next = parseTabs(JSON.parse(JSON.stringify(restored)))!
      expect(restoreDrafts(next.groups, next.unavailable!, roots)).toEqual(
        restored,
      )
    }
  })

  it('keeps competing drafts for the same document even without a clean pane', () => {
    const first = draft('')
    const second = draft('other')
    const third = { ...draft('foreign'), worktree: '/two' }
    expect(restoreDrafts([], [first, second, third], roots)).toEqual({
      groups: [{ tabs: [first, third] }],
      unavailable: [review(second)],
    })
    expect(
      restoreDrafts([{ tabs: [first] }, { tabs: [second] }], [], roots),
    ).toEqual({
      groups: [{ tabs: [first] }, { tabs: [first] }],
      unavailable: [review(second)],
    })
  })

  it('leaves separate drafts in review after save, close and restart', () => {
    const before = draft('before')
    const { unavailable } = restoreDrafts(
      [{ tabs: [draft('after')] }],
      [before],
      roots,
    )
    for (const groups of [[], [{ tabs: [file] }]]) {
      const state = parseTabs(
        JSON.parse(JSON.stringify({ groups, unavailable })),
      )!
      expect(restoreDrafts(state.groups, state.unavailable!, roots)).toEqual({
        groups,
        unavailable: [review(before)],
      })
    }
  })

  it('restores the shared history and keeps each pane selection and scroll position', () => {
    const saved = draft('text')
    const first = {
      ...saved,
      editor: { ...saved.editor, history: undefined, anchor: 0, top: 15 },
    }
    const clean = {
      ...preview,
      editor: { ...first.editor, draft: undefined, head: 3, left: 10 },
    }
    const groups = [first, clean, saved].map((tab) => ({ tabs: [tab] }))
    const { groups: restored } = restoreDrafts(groups, [], roots)
    expect(restored).toEqual([
      { tabs: [{ ...file, editor: { ...saved.editor, anchor: 0, top: 15 } }] },
      {
        tabs: [
          {
            ...file,
            editor: { ...saved.editor, anchor: 0, top: 15, head: 3, left: 10 },
          },
        ],
      },
      { tabs: [saved] },
    ])
  })

  it('keeps one separate copy of a late draft through a failed write and a retry', async () => {
    const journal = new WorkspaceJournal()
    const earlier = draft('')
    const newer = draft('new')
    const save = (key: string) => {
      if (key !== 'one' || refused) throw new Error('write refused')
    }
    let refused = true
    journal.activate({ key: 'one', save }, () => ({
      groups: [{ tabs: [newer] }],
    }))
    journal.keepDraft(file.worktree, file.path, earlier.editor)
    journal.keepDraft(file.worktree, file.path, earlier.editor)
    const [kept] = journal.missing('one')!
    expect(journal.missing('one')).toEqual([review(earlier)])
    expect(await journal.discard('one', kept!)).toBe(false)
    expect(journal.missing('one')).toEqual([review(earlier)])
    refused = false
    expect(await journal.discard('one', kept!)).toBe(true)
    expect(journal.missing('one')).toEqual([])
  })

  it('backs up a returned file before its editor mounts and keeps drafts the dock cannot open', async () => {
    const journal = new WorkspaceJournal()
    const restored = draft('')
    const other = { ...draft('pending'), path: 'other.txt' }
    const unavailable = [restored, other]
    const panels: { params: WorkspaceTab }[] = []
    const writes: unknown[] = []
    journal.activate(
      {
        key: 'one',
        save: (_, state) => {
          writes.push(state)
        },
      },
      () => captureTabs([{ panels, activePanel: panels[0] }]),
      { groups: [], unavailable },
    )
    journal.restoreMissing('other', ['/one'], () => true)
    journal.restoreMissing('one', ['/two'], () => true)
    expect(journal.missing('one')).toBe(unavailable)
    journal.restoreMissing('one', ['/one'], (tab) => {
      if (tab !== restored) return false
      panels.push({ params: tab })
      return true
    })
    journal.restoreMissing('one', ['/one'], () => true)
    await journal.flush()
    expect(journal.missing('one')).toEqual([review(other)])
    expect(writes).toEqual([
      {
        groups: [{ active: 0, tabs: [restored] }],
        unavailable: [review(other)],
      },
    ])
  })
})
