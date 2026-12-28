import { describe, expect, it } from 'vitest'
import { tabContent } from '../src/pages/workbench/model/tab-content.ts'

describe('what a tab shows', () => {
  it('gives a text file of a worktree a code editor, and no Markdown', () => {
    const content = tabContent({ kind: 'file', worktree: '/w', path: 'a.ts' })
    expect(content.file).toMatchObject({ kind: 'file', path: 'a.ts' })
    expect(content.code).toBe(content.file)
    expect(content.markdown).toBeUndefined()
    expect(content.instruction).toBe(false)
  })

  it('gives a Markdown file its text in a code editor and its preview, but a preview no code editor', () => {
    const text = tabContent({ kind: 'file', worktree: '/w', path: 'a.md' })
    expect(text.markdown?.kind).toBe('file')
    expect(text.code).toBe(text.file)
    const preview = tabContent({
      kind: 'preview',
      worktree: '/w',
      path: 'a.md',
    })
    expect(preview.markdown?.kind).toBe('preview')
    expect(preview.code).toBeUndefined()
  })

  it('gives a diff a code editor, and a review none', () => {
    const diff = tabContent({ kind: 'diff', worktree: '/w', path: 'a.md' })
    expect(diff.code?.kind).toBe('diff')
    expect(diff.markdown).toBeUndefined()
    const review = tabContent({
      kind: 'review',
      worktree: '/w',
      path: 'a.ts',
      comparison: 'staged',
    })
    expect(review.file?.kind).toBe('review')
    expect(review.code).toBeUndefined()
  })

  it('takes a file outside the worktrees as a file of a worktree', () => {
    const content = tabContent({ kind: 'file', path: '/tmp/a.ts', loose: 't1' })
    expect(content.file).toBeUndefined()
    expect(content.loose).toMatchObject({ path: '/tmp/a.ts', loose: 't1' })
    expect(content.code).toBe(content.loose)
    expect(content.instruction).toBe(false)
  })

  it('takes a file tab with no worktree and no token as an instruction of an agent', () => {
    const content = tabContent({ kind: 'file', path: '/home/u/AGENTS.md' })
    expect(content.instruction).toBe(true)
    expect(content.code).toBeUndefined()
  })

  it('finds nothing to edit in a terminal or in no tab', () => {
    expect(tabContent({ kind: 'terminal', sessionId: 's1' })).toMatchObject({
      code: undefined,
      markdown: undefined,
      instruction: false,
    })
    expect(tabContent(undefined).instruction).toBe(false)
  })
})
