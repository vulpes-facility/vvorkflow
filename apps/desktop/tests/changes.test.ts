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

describe('the images of a file that a program writes in many steps', () => {
  let tell: (paths: WorktreeChange['paths']) => void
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
        tell = (paths) => listener({ worktree, paths })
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
