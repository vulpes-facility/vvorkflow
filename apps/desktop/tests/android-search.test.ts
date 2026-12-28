import { beforeEach, describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }))
const { searchWorktrees } = await import('@/pages/android/model/search')
const { searchText } = await import('@/shared/api')

const flags = { matchCase: false, wholeWord: false, regex: false }
const sent = () =>
  invoke.mock.calls.map(([, value]) => {
    const { method, params } = (
      value as { request: { method: string; params: { worktree?: string } } }
    ).request
    return params.worktree ? `${method} ${params.worktree}` : method
  })
const page = (search: number, done: boolean) => ({
  search,
  matches: [],
  done,
  truncated: false,
})

beforeEach(() => {
  invoke.mockReset()
})

describe('the text search of the worktrees on a phone', () => {
  it('searches each worktree in turn', async () => {
    invoke
      .mockResolvedValueOnce(page(1, true))
      .mockResolvedValueOnce(page(2, true))
    const trees = []
    for await (const { worktree } of searchWorktrees(
      searchText,
      ['/a', '/b'],
      'job',
      flags,
      new AbortController().signal,
    ))
      trees.push(worktree)
    expect(trees).toEqual(['/a', '/b'])
    expect(sent()).toEqual(['search.text /a', 'search.text /b'])
  })

  it('starts no search of the next worktree after an abort', async () => {
    let more: (value: unknown) => void = () => {}
    invoke
      .mockResolvedValueOnce(page(1, false))
      .mockReturnValueOnce(new Promise((resolve) => (more = resolve)))
      .mockResolvedValue({})
    const stop = new AbortController()
    const trees: string[] = []
    const search = (async () => {
      for await (const { worktree } of searchWorktrees(
        searchText,
        ['/a', '/b'],
        'job',
        flags,
        stop.signal,
      ))
        trees.push(worktree)
    })()
    await vi.waitFor(() =>
      expect(sent()).toEqual(['search.text /a', 'search.more']),
    )
    stop.abort()
    // The stop on the PC ends the page on its way.
    more({ ...page(1, true), truncated: true })
    await search
    expect(trees).toEqual(['/a'])
    expect(sent()).toEqual(['search.text /a', 'search.more', 'search.cancel'])

    // An aborted signal starts no search at all.
    invoke.mockReset()
    for await (const found of searchWorktrees(
      searchText,
      ['/a', '/b'],
      'job',
      flags,
      stop.signal,
    ))
      expect.unreachable(found.worktree)
    expect(invoke).not.toHaveBeenCalled()
  })
})
