import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readAfterChanges,
  type ChangeSource,
} from '@/pages/workbench/model/changes'
import {
  engineKeys,
  fileIds,
  readsAgain,
  readsImageAgain,
  readsStatusAgain,
} from '@/pages/workbench/model/query-keys'
import type { WorktreeChange } from '@/shared/api'

const worktree = '/code/app'
const file = fileIds.worktree('engine', worktree, 'src/a.ts')
const media = (path: string) =>
  engineKeys.media('local', fileIds.worktree('engine', worktree, path))
const keys = {
  root: engineKeys.directory('local', 'engine', worktree, ''),
  src: engineKeys.directory('local', 'engine', worktree, 'src'),
  status: engineKeys.status('local', 'engine', worktree),
  file: engineKeys.file('local', file),
  document: engineKeys.document('local', 'engine', worktree, 'report.pdf'),
  image: media('docs/chart.png'),
  video: media('docs/clip.webm'),
  head: engineKeys.head('local', file),
  other: engineKeys.file(
    'local',
    fileIds.worktree('engine', '/code/other', 'src/a.ts'),
  ),
  project: engineKeys.open('local', worktree),
  git: engineKeys.gitState('local', worktree),
  remote: engineKeys.file('remote-1', file),
}
const read = (paths: string[] | null) =>
  Object.entries(keys)
    .filter(([, key]) => readsAgain('local', { worktree, paths }, key))
    .map(([name]) => name)

describe('the reads after a change', () => {
  it('reads the folders of the changed paths and the open files among them', () => {
    expect(read(['src/a.ts'])).toEqual(['src', 'file'])
    expect(read(['report.pdf'])).toEqual(['root', 'document'])
    expect(read(['README.md'])).toEqual(['root'])
  })

  it('reads an open part on every write and its folder on a change of entries', () => {
    const path = 'src/manual.part'
    const key = engineKeys.file(
      'local',
      fileIds.worktree('engine', worktree, path),
    )
    const write = { worktree, paths: [path], listingUnchanged: true }
    expect(readsAgain('local', write, key)).toBe(true)
    expect(readsAgain('local', write, keys.src)).toBe(false)
    expect(read([path])).toEqual(['src'])
    expect(read([path, 'src/manual'])).toEqual(['src'])
    expect(readsAgain('local', { ...write, paths: null }, keys.src)).toBe(true)
  })

  it('reads an image of the changed paths later, and no video that plays', () => {
    const later = (paths: string[] | null) =>
      Object.entries(keys)
        .filter(([, key]) => readsImageAgain('local', { worktree, paths }, key))
        .map(([name]) => name)
    expect(later(['docs/chart.png', 'docs/clip.webm'])).toEqual(['image'])
    expect(later(['docs/other.png'])).toEqual([])
    expect(later(null)).toEqual(['image'])
  })

  it('reads each folder, file, and text of HEAD of the worktree when each path can be new', () => {
    expect(read(null)).toEqual(['root', 'src', 'file', 'document', 'head'])
  })

  it('reads the git status of the worktree later, only on the engine of the change', () => {
    expect(
      Object.entries(keys)
        .filter(([, key]) => readsStatusAgain('local', worktree, key))
        .map(([name]) => name),
    ).toEqual(['status', 'git'])
  })
})

describe('files that a program writes in many steps', () => {
  let tell: (paths: WorktreeChange['paths'], listingUnchanged?: boolean) => void
  let stop: () => void
  const client = new QueryClient()
  const reads: Record<string, number> = {}

  beforeEach(() => {
    vi.useFakeTimers()
    for (const path of ['chart.png', 'logo.png', 'clip.webm']) {
      reads[path] = 0
      new QueryObserver(client, {
        queryKey: media(path),
        queryFn: () => ++reads[path],
      }).subscribe(() => {})
    }
    const changes: ChangeSource = {
      watch: () => Promise.resolve(),
      subscribe: (listener) => {
        tell = (paths, listingUnchanged) =>
          listener({ worktree, paths, listingUnchanged })
        return () => {}
      },
    }
    stop = readAfterChanges(changes, 'local', client)
  })
  afterEach(() => {
    stop()
    client.clear()
    vi.useRealTimers()
  })

  it('refreshes the folder on creation and publication and the image after publication', async () => {
    const folder = vi.fn(() => [])
    const status = vi.fn(() => [])
    new QueryObserver(client, {
      queryKey: keys.root,
      queryFn: folder,
    }).subscribe(() => {})
    new QueryObserver(client, {
      queryKey: keys.status,
      queryFn: status,
    }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(0)
    folder.mockClear()
    status.mockClear()
    const part = 'chart.png.part'
    tell([part])
    await vi.advanceTimersByTimeAsync(100)
    for (let write = 0; write < 100; write += 1) {
      tell([part], true)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(folder).toHaveBeenCalledTimes(1)
    expect(status).not.toHaveBeenCalled()
    expect(reads['chart.png']).toBe(1)
    tell([part, 'chart.png'])
    await vi.advanceTimersByTimeAsync(300)
    expect(folder).toHaveBeenCalledTimes(2)
    expect(status).toHaveBeenCalledTimes(1)
    expect(reads['chart.png']).toBe(2)
  })

  it('reads the image once, after the last write', async () => {
    await vi.advanceTimersByTimeAsync(0)
    for (let write = 0; write < 50; write += 1) {
      tell(['chart.png', 'clip.webm'])
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(reads).toEqual({ 'chart.png': 1, 'logo.png': 1, 'clip.webm': 1 })
    await vi.advanceTimersByTimeAsync(300)
    expect(reads).toEqual({ 'chart.png': 2, 'logo.png': 1, 'clip.webm': 1 })
  })

  it('reads one image while the writes of another go on', async () => {
    await vi.advanceTimersByTimeAsync(0)
    tell(['logo.png'])
    for (let write = 0; write < 5; write += 1) {
      tell(['chart.png'])
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(reads).toEqual({ 'chart.png': 1, 'logo.png': 2, 'clip.webm': 1 })
  })
})
