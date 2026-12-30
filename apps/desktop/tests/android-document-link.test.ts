import { describe, expect, it, vi } from 'vitest'
import { linkedEntry } from '@/pages/android/model/document-link'
import type { LocateLinks, Location } from '@/shared/api'

describe('the link of a document on a phone', () => {
  const document = { worktree: '/repo', path: 'docs/guide.md' }
  const follow = (found: Location) => {
    const locate = vi.fn<LocateLinks>(async () => [found])
    const entry = linkedEntry(locate, document, '../a.md', ['/repo', '/web'])
    return { locate, entry }
  }

  it('leads to an entry of each open worktree, and never asks for a file outside them', async () => {
    const found: Location = {
      kind: 'worktree',
      worktree: '/web',
      path: 'a.md',
      entry: 'file',
    }
    const { locate, entry } = follow(found)
    expect(await entry).toEqual(found)
    expect(locate).toHaveBeenCalledWith({
      base: { kind: 'document', ...document },
      paths: ['../a.md'],
      worktrees: ['/repo', '/web'],
      outside: false,
    })
  })

  it('tells why it opens nothing', async () => {
    await expect(
      follow({ kind: 'missing', worktree: '/repo', path: 'a.md' }).entry,
    ).rejects.toThrow('../a.md does not exist.')
    await expect(follow({ kind: 'none' }).entry).rejects.toThrow(
      '../a.md is not in an open folder of the workspace.',
    )
    await expect(follow({ kind: 'late' }).entry).rejects.toThrow(
      'The search for ../a.md took too long.',
    )
  })
})
