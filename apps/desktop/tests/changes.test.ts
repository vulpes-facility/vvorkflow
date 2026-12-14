import { describe, expect, it } from 'vitest'
import { readsAgain } from '@/pages/workbench/model/changes'

const worktree = '/code/app'
const keys = {
  root: ['explorer', 'engine', 'directory', worktree, ''],
  src: ['explorer', 'engine', 'directory', worktree, 'src'],
  status: ['explorer', 'engine', 'status', worktree],
  file: ['file', 'engine', worktree, 'src/a.ts'],
  document: ['document', 'engine', worktree, 'report.pdf'],
  head: ['head', 'engine', worktree, 'src/a.ts'],
  other: ['file', 'engine', '/code/other', 'src/a.ts'],
  project: ['engine', 'open', worktree],
}
const read = (paths: string[] | null) =>
  Object.entries(keys)
    .filter(([, key]) => readsAgain({ worktree, paths }, key))
    .map(([name]) => name)

describe('the reads after a change', () => {
  it('reads the folders of the changed paths and the open files among them', () => {
    expect(read(['src/a.ts'])).toEqual(['src', 'file'])
    expect(read(['report.pdf'])).toEqual(['root', 'document'])
    expect(read(['README.md'])).toEqual(['root'])
  })

  it('reads each folder, file, and text of HEAD of the worktree when each path can be new', () => {
    expect(read(null)).toEqual(['root', 'src', 'file', 'document', 'head'])
  })
})
