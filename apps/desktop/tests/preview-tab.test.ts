import { describe, expect, it } from 'vitest'
import {
  markdownToggle,
  normalizeGroupPreviews,
  replaceTarget,
} from '../src/pages/workbench/model/preview-tab.ts'
import type {
  EditorSnapshot,
  WorkspaceTab,
} from '../src/pages/workbench/model/workspace-tabs.ts'

// Preview tabs (docs/architecture/workbench.md, "Tabs"): the next preview
// takes the place of the clean preview tab of its group, and a group keeps at
// most one preview tab.

const readme = { id: 'readme' }
const notes = { id: 'notes', preview: true }

describe('replaceTarget', () => {
  it('gives the clean preview tab of the group', () => {
    expect(replaceTarget([readme, notes], 'app')).toBe(notes)
  })

  it('gives none when the group has no preview tab', () => {
    expect(replaceTarget([readme], 'app')).toBeUndefined()
    expect(replaceTarget([], 'app')).toBeUndefined()
  })

  it('gives none when the group already has the file, which then shows', () => {
    expect(replaceTarget([readme, notes], 'notes')).toBeUndefined()
    expect(replaceTarget([readme, notes], 'readme')).toBeUndefined()
  })

  it('never gives a preview tab with unsaved edits', () => {
    expect(
      replaceTarget([readme, { ...notes, dirty: true }], 'app'),
    ).toBeUndefined()
  })
})

const file = (path: string, more: Partial<WorkspaceTab> = {}) =>
  ({ kind: 'file', worktree: '/code/app', path, ...more }) as WorkspaceTab

describe('normalizeGroupPreviews', () => {
  it('keeps the first preview tab of a group, and makes the others normal tabs', () => {
    expect(
      normalizeGroupPreviews([
        file('a.ts'),
        file('b.ts', { preview: true }),
        file('c.ts', { preview: true }),
      ]),
    ).toEqual([file('a.ts'), file('b.ts', { preview: true }), file('c.ts')])
  })

  it('makes a preview tab with a draft a normal tab', () => {
    const editor: EditorSnapshot = {
      ...{ anchor: 0, head: 0, top: 0, left: 0 },
      draft: { text: 'edited', expected: 'v1' },
    }
    expect(
      normalizeGroupPreviews([
        file('a.ts', { preview: true, editor }),
        file('b.ts', { preview: true }),
      ]),
    ).toEqual([file('a.ts', { editor }), file('b.ts', { preview: true })])
  })

  it('makes a preview flag on another kind of tab a normal tab', () => {
    const diff = {
      ...file('a.ts'),
      kind: 'diff',
      preview: true,
    } as WorkspaceTab
    expect(normalizeGroupPreviews([diff])).toEqual([
      { kind: 'diff', worktree: '/code/app', path: 'a.ts' },
    ])
  })

  it('keeps a preview review of changes, which is read-only, as the one preview tab', () => {
    const review = (comparison: string, preview?: true) =>
      ({
        kind: 'review',
        worktree: '/code/app',
        path: 'a.ts',
        comparison,
        ...(preview && { preview }),
      }) as WorkspaceTab
    expect(
      normalizeGroupPreviews([
        review('working', true),
        file('b.ts', { preview: true }),
        review('staged', true),
      ]),
    ).toEqual([review('working', true), file('b.ts'), review('staged')])
  })

  it('keeps a group with no preview tab as it is', () => {
    const tabs = [file('a.ts'), file('b.ts')]
    expect(normalizeGroupPreviews(tabs)).toEqual(tabs)
  })
})

describe('the Markdown view of a tab', () => {
  it('switches a saved file both ways without replacing its panel', () => {
    const preview = markdownToggle({ kind: 'file' }, false)
    expect(preview).toEqual({ kind: 'preview', inPlace: true })
    expect(markdownToggle({ kind: 'preview', inPlace: true }, false)).toEqual({
      kind: 'file',
      inPlace: undefined,
    })
  })

  it('keeps an unsaved editor open and returns to it from the separate preview', () => {
    expect(markdownToggle({ kind: 'file' }, true)).toBe('open-preview')
    expect(markdownToggle({ kind: 'preview' }, false)).toBe('return-to-file')
  })
})
