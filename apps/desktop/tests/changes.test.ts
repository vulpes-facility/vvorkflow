import { describe, expect, it } from 'vitest'
import {
  engineKeys,
  fileIds,
  readsAgain,
  readsStatusAgain,
} from '@/pages/workbench/model/query-keys'

const worktree = '/code/app'
const file = fileIds.worktree('engine', worktree, 'src/a.ts')
const keys = {
  root: engineKeys.directory('local', 'engine', worktree, ''),
  src: engineKeys.directory('local', 'engine', worktree, 'src'),
  status: engineKeys.status('local', 'engine', worktree),
  file: engineKeys.file('local', file),
  document: engineKeys.document('local', 'engine', worktree, 'report.pdf'),
  media: engineKeys.media(
    'local',
    fileIds.worktree('engine', worktree, 'docs/chart.png'),
  ),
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

  it('reads the state of an image that appeared or changed', () => {
    expect(read(['docs/chart.png'])).toEqual(['media'])
  })

  it('reads each folder, file, and text of HEAD of the worktree when each path can be new', () => {
    expect(read(null)).toEqual([
      'root',
      'src',
      'file',
      'document',
      'media',
      'head',
    ])
  })

  it('reads the git status of the worktree later, only on the engine of the change', () => {
    expect(
      Object.entries(keys)
        .filter(([, key]) => readsStatusAgain('local', worktree, key))
        .map(([name]) => name),
    ).toEqual(['status', 'git'])
  })
})
