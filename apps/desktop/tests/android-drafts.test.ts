import { afterEach, expect, it, vi } from 'vitest'
import { DraftBook } from '../src/pages/android/model/drafts'

const file = { worktree: '/project', path: 'index.ts' }
const edit = { text: 'on phone', version: 'before' }
afterEach(() => vi.useRealTimers())

it('saves one private workspace snapshot per edit burst, including same-path files in separate worktrees', async () => {
  vi.useFakeTimers()
  const save = vi.fn(async () => {})
  const book = new DraftBook('workspace', null, save)
  book.update(file, { ...edit, text: '' })
  book.update(file, edit)
  book.update({ ...file, worktree: '/other' }, edit)
  expect(save).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(401)
  expect(save).toHaveBeenCalledExactlyOnceWith('workspace', {
    android: 1,
    drafts: [
      { ...file, ...edit },
      { ...file, ...edit, worktree: '/other' },
    ],
  })
})

it('serializes an edit and a discard during a slow write without mutating the first snapshot', async () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  const save = vi.fn(async (_key: string, _state: unknown) => promise)
  const book = new DraftBook('workspace', null, save)
  book.update(file, edit)
  const flush = book.flush()
  await Promise.resolve()
  book.update(file, { ...edit, text: 'after' })
  book.update(file)
  expect(book.flush()).toBe(flush)
  expect(save).toHaveBeenCalledTimes(1)
  resolve()
  await flush
  expect(save.mock.calls).toEqual([
    ['workspace', { android: 1, drafts: [{ ...file, ...edit }] }],
    ['workspace', { android: 1, drafts: [] }],
  ])
})

it('recovers a failed backup and retries with the latest text', async () => {
  const save = vi.fn(async () => {}).mockRejectedValueOnce(new Error('full'))
  const book = new DraftBook('workspace', null, save)
  book.update(file, edit)
  await expect(book.flush()).rejects.toThrow('full')
  expect(book.failure()).toBe('full')
  book.update(file, { ...edit, text: 'retry' })
  await book.flush()
  expect(book.failure()).toBeUndefined()
  expect(save).toHaveBeenLastCalledWith('workspace', {
    android: 1,
    drafts: [{ ...file, ...edit, text: 'retry' }],
  })
})

it('keeps edits made while saving against the newly written PC version', async () => {
  const book = new DraftBook(
    'workspace',
    { android: 1, drafts: [{ ...file, ...edit }] },
    async () => {},
  )
  book.update(file, { ...edit, text: 'during save' })
  book.saved(file, { text: edit.text, version: 'written' })
  expect(book.snapshot()).toEqual([
    { ...file, text: 'during save', version: 'written' },
  ])
  book.saved(file, { text: 'during save', version: 'second' })
  expect(book.snapshot()).toEqual([])
  await book.flush()
})

it('never replaces a damaged or unknown backup with an empty workspace', () => {
  for (const state of [
    { android: 2, drafts: [] },
    { android: 1, drafts: [file] },
    { tabs: [] },
  ])
    expect(() => new DraftBook('workspace', state)).toThrow()
})
