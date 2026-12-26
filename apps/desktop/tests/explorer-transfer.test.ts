import { describe, expect, it, vi } from 'vitest'
import type { RowPlace } from '../src/pages/workbench/model/explorer'
import {
  applyExplorerBatch,
  canTransferAll,
  suggestName,
  type ExplorerTransfer,
} from '../src/pages/workbench/model/explorer-transfer'

const file = (path: string, worktree = '/project'): RowPlace => ({
  kind: 'file',
  worktree,
  path,
})
const folder = (path: string): RowPlace => ({ ...file(path), kind: 'folder' })
const items = [file('first.ts'), file('src/name.ts'), folder('assets')]
const place = folder('out')
const active = () => false

describe('Explorer transfers', () => {
  it('checks every source before writing anything', async () => {
    const move = vi.fn()
    for (const item of [
      file('out/there'),
      file('there', '/other'),
      place,
      { ...folder(''), kind: 'worktree' } as const,
    ]) {
      const batch: ExplorerTransfer = {
        kind: 'move',
        items: [...items, item],
        place,
      }
      expect(canTransferAll(batch)).toBe(false)
      await expect(applyExplorerBatch({ move }, batch, active)).rejects.toThrow(
        'same worktree',
      )
    }
    expect(move).not.toHaveBeenCalled()
  })

  it('awaits each move before the next and uses the same worktree', async () => {
    let release!: () => void
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    const move = vi.fn(async () => {}).mockReturnValueOnce(first)
    const result = applyExplorerBatch(
      { move },
      { kind: 'move', items, place },
      active,
    )
    expect(move).toHaveBeenCalledOnce()
    release()
    expect(await result).toEqual({ completed: 3 })
    expect(move.mock.calls).toEqual([
      ['/project', 'first.ts', 'out/first.ts'],
      ['/project', 'src/name.ts', 'out/name.ts'],
      ['/project', 'assets', 'out/assets'],
    ])
  })

  it('returns the failed item, retries only that name and uses the parent of the paste target', async () => {
    const error = Object.assign(new Error('Taken'), { code: 'conflict' })
    const copy = vi
      .fn(async () => {})
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(error)
    const batch: ExplorerTransfer = {
      kind: 'copy',
      items,
      place: file('out/target.md'),
    }
    const result = await applyExplorerBatch({ copy }, batch, active)
    expect(result).toEqual({ completed: 1, failure: { item: items[1], error } })
    expect(copy).toHaveBeenCalledTimes(2)
    const next = { ...batch, items: items.slice(result.completed) }
    expect(await applyExplorerBatch({ copy }, next, active, 'new.ts')).toEqual({
      completed: 2,
    })
    expect(copy.mock.calls).toEqual([
      ['/project', 'first.ts', 'out/first.ts'],
      ['/project', 'src/name.ts', 'out/name.ts'],
      ['/project', 'src/name.ts', 'out/new.ts'],
      ['/project', 'assets', 'out/assets'],
    ])
  })

  it('stops on the first trash refusal so retries exclude successful items', async () => {
    const error = new Error('Trash is unavailable.')
    const trash = vi
      .fn(async () => {})
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(error)
    const result = await applyExplorerBatch(
      { trash },
      { kind: 'trash', items },
      active,
    )
    expect(result).toEqual({ completed: 1, failure: { item: items[1], error } })
    await applyExplorerBatch(
      { trash },
      { kind: 'trash', items: items.slice(result.completed) },
      active,
    )
    expect(trash.mock.calls).toEqual([
      ['/project', 'first.ts'],
      ['/project', 'src/name.ts'],
      ['/project', 'src/name.ts'],
      ['/project', 'assets'],
    ])
  })

  it('cancels between writes without undoing the completed operation', async () => {
    let cancelled = false
    const copy = vi.fn(async () => {
      cancelled = true
    })
    const result = await applyExplorerBatch(
      { copy },
      { kind: 'copy', items, place },
      () => cancelled,
    )
    expect(copy).toHaveBeenCalledOnce()
    expect(result).toEqual({ completed: 1 })
  })

  it('suggests a free name without treating a folder or a dotfile as an extension', () => {
    expect(
      suggestName(
        file('src/a.test.ts'),
        new Set(['a.test copy.ts', 'a.test copy 2.ts']),
      ),
    ).toBe('a.test copy 3.ts')
    expect(suggestName(file('.env'), new Set())).toBe('.env copy')
    expect(suggestName(folder('v1.2'), new Set())).toBe('v1.2 copy')
  })
})
