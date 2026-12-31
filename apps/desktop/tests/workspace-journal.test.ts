import { describe, it, expect, vi } from 'vitest'
import { WorkspaceJournal } from '../src/pages/workbench/model/workspace-journal'
import {
  parseTabs,
  type WorkspaceTabs,
} from '../src/pages/workbench/model/workspace-tabs'

describe('workspace backups', () => {
  it('keeps missing drafts until a confirmed removal reaches the right backup', async () => {
    const journal = new WorkspaceJournal()
    const writes: WorkspaceTabs[] = []
    const saved = (path: string, text: string) => ({
      kind: 'file' as const,
      path,
      worktree: '/gone',
      editor: {
        anchor: 0,
        head: 0,
        top: 0,
        left: 0,
        draft: { text, expected: 'before' },
      },
    })
    const empty = saved('a.md', '')
    const other = saved('b.md', 'keep\r\n')
    const state = { groups: [], unavailable: [empty, other] }
    let reject = true
    const changed = vi.fn()
    const unsubscribe = journal.subscribeRecovery(changed)
    journal.activate(
      {
        key: 'a',
        save: (_key, next) => {
          if (reject) throw new Error('No space')
          writes.push(next)
        },
      },
      () => ({ groups: [] }),
      state,
    )
    expect(journal.missing('other')).toBeUndefined()
    expect(await journal.discard('other', empty)).toBe(false)
    expect(await journal.discard('a', empty)).toBe(false)
    expect(journal.missing('a')).toEqual([empty, other])
    reject = false
    expect(await journal.flush()).toBe(true)
    expect(writes[0]?.unavailable).toEqual([empty, other])
    const discard = journal.discard('a', empty)
    expect(await journal.discard('a', other)).toBe(false)
    expect(await discard).toBe(true)
    expect(writes[1]?.unavailable).toEqual([other])
    expect(await journal.discard('a', empty)).toBe(false)
    expect(await journal.discard('a', other)).toBe(true)
    expect(writes[2]?.unavailable).toBeUndefined()
    expect(changed).toHaveBeenCalledTimes(3)
    unsubscribe()
  })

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
  it('writes the workspace of a switch when a write of the last one is still on its way', async () => {
    const journal = new WorkspaceJournal()
    const writes: { key: string; state: WorkspaceTabs }[] = []
    let finish = () => {}
    const slow = new Promise<void>((resolve) => {
      finish = resolve
    })
    const save = async (key: string, state: WorkspaceTabs) => {
      writes.push({ key, state })
      if (key === 'a') await slow
    }
    journal.activate({ key: 'a', save }, () => ({ groups: [] }), {
      groups: [],
      expanded: ['a-tree'],
    })
    // The backup of A starts, as the timer after a change starts it.
    journal.changed()
    void journal.flush()
    await Promise.resolve()

    // The window switches to B while the engine writes A, and B changes.
    journal.activate({ key: 'b', save }, () => ({ groups: [] }), {
      groups: [],
      expanded: ['b-tree'],
    })
    journal.changed()
    // The window closes.
    const close = journal.flush()
    finish()

    await expect(close).resolves.toBe(true)
    expect(writes.map(({ key, state }) => [key, state.expanded])).toEqual([
      ['a', ['a-tree']],
      ['b', ['b-tree']],
    ])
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
  it('starts a backup at most once in each interval while the user types, and a flush writes the last change at once', async () => {
    vi.useFakeTimers()
    try {
      const journal = new WorkspaceJournal()
      const starts: number[] = []
      let text = ''
      const written: string[] = []
      journal.activate(
        {
          key: 'a',
          save: async (_, state) => {
            starts.push(Date.now())
            written.push(state.search!.query)
            // A slow write, so that keystrokes arrive during it.
            await new Promise((resolve) => setTimeout(resolve, 200))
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
      // A keystroke each 50 ms for 6 s.
      for (let at = 0; at < 6000; at += 50) {
        text += 'x'
        journal.changed()
        await vi.advanceTimersByTimeAsync(50)
      }
      const gaps = starts.slice(1).map((at, index) => at - starts[index]!)
      expect(starts.length).toBeGreaterThanOrEqual(5)
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(750)

      // The window leaves during a timed write: the flush writes the last
      // change after it, with no wait for the next interval.
      await vi.advanceTimersByTimeAsync(2000)
      const count = starts.length
      text += 'y'
      journal.changed()
      await vi.advanceTimersByTimeAsync(750)
      text += 'z'
      journal.changed()
      const leave = journal.flush()
      await vi.advanceTimersByTimeAsync(400)
      await expect(leave).resolves.toBe(true)
      expect(starts).toHaveLength(count + 2)
      expect(written.at(-1)).toBe(text)
    } finally {
      vi.useRealTimers()
    }
  })
  it('writes the side bar state only when it changes', async () => {
    vi.useFakeTimers()
    try {
      const journal = new WorkspaceJournal()
      const writes: WorkspaceTabs[] = []
      const search = {
        query: 'needle',
        matchCase: false,
        wholeWord: false,
        regex: false,
        root: undefined,
      }
      journal.activate(
        { key: 'a', save: (_, state) => void writes.push(state) },
        () => ({ groups: [] }),
        parseTabs({
          groups: [],
          expanded: ['tree', 'src'],
          search: {
            regex: false,
            wholeWord: false,
            matchCase: false,
            query: 'needle',
          },
        }),
      )
      // The views report the state that they restored when they mount.
      journal.expand(['tree', 'src'])
      journal.searched({ ...search })
      await vi.runAllTimersAsync()
      expect(writes).toHaveLength(0)

      journal.expand(['tree'])
      journal.searched({ ...search, query: 'other' })
      await vi.runAllTimersAsync()
      expect(writes).toEqual([
        {
          groups: [],
          expanded: ['tree'],
          search: { ...search, query: 'other' },
        },
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
