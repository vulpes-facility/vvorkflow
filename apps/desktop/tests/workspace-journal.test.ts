import { describe, it, expect, vi } from 'vitest'
import { WorkspaceJournal } from '../src/pages/workbench/model/workspace-journal'
import {
  parseTabs,
  type WorkspaceTabs,
} from '../src/pages/workbench/model/workspace-tabs'

describe('workspace backups', () => {
  it('includes edits made while the engine saves and never races an older write', async () => {
    const journal = new WorkspaceJournal()
    const writes: string[] = []
    let text = 'first'
    let finish = () => {}
    const saving = new Promise<void>((resolve) => {
      finish = resolve
    })
    journal.activate(
      {
        key: 'a',
        save: async (key, state) => {
          writes.push(key + state.search!.query)
          await saving
        },
      },
      () => ({
        groups: [],
        search: {
          query: text,
          regex: false,
          matchCase: false,
          wholeWord: false,
        },
      }),
    )
    const result = journal.flush()
    await Promise.resolve()
    text = 'second'
    journal.changed()
    expect(journal.flush()).toBe(result)
    expect(writes).toEqual(['afirst'])
    finish()
    await expect(result).resolves.toBe(true)
    expect(writes).toEqual(['afirst', 'asecond'])
  })
  it('blocks a switch after a failed backup and lets the user retry', async () => {
    const journal = new WorkspaceJournal()
    const report = vi.fn()
    journal.onFailure(report)
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error('Disk full'))
      .mockResolvedValue(undefined)
    journal.activate({ key: 'a', save }, () => ({ groups: [] }))
    await expect(journal.flush()).resolves.toBe(false)
    expect(report).toHaveBeenCalledWith('Disk full')
    await expect(journal.flush()).resolves.toBe(true)
    expect(save).toHaveBeenCalledTimes(2)
  })
  it('preserves inaccessible drafts and isolates editor and sidebar state', async () => {
    const journal = new WorkspaceJournal()
    const editor = {
      anchor: 0,
      head: 2,
      top: 15,
      left: 0,
      draft: { text: '한글\r\n', expected: 'v1' },
    }
    const state: WorkspaceTabs = {
      groups: [],
      expanded: ['tree'],
      unavailable: [{ kind: 'file', path: 'x', worktree: 'a', editor }],
    }
    const writes: WorkspaceTabs[] = []
    const save = (_: string, s: WorkspaceTabs) => {
      writes.push(s)
    }
    journal.activate({ key: 'a', save }, () => ({ groups: [] }), state)
    const remove = journal.register('file', () => editor)
    await journal.flush()
    journal.activate({ key: 'b', save }, () => ({ groups: [] }))
    expect(journal.editor('file')).toBeUndefined()
    const next = { ...editor, head: 0 }
    journal.register('file', () => next)
    remove()
    expect(journal.editor('file')).toEqual(next)
    await journal.flush()
    expect(parseTabs(writes[0])).toEqual(state)
    expect(writes[1]).toEqual({ groups: [] })
  })
})
