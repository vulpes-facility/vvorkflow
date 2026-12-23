import { describe, expect, it } from 'vitest'
import { pathStatus, type GitStatus } from '../src/shared/git'

type Changed = { path: string; status: GitStatus }

describe('pathStatus', () => {
  const changes: Changed[] = [
    { path: 'src/a.ts', status: 'modified' },
    { path: 'src/deep/b.ts', status: 'conflict' },
    { path: 'src/new.ts', status: 'added' },
    { path: 'scratch/', status: 'untracked' },
    { path: 'dist/', status: 'ignored' },
    { path: 'src/cache.log', status: 'ignored' },
  ]

  it('gives a file its own status, and no status without a change', () => {
    expect(pathStatus(changes, 'src/a.ts', false)).toBe('modified')
    expect(pathStatus(changes, 'src/b.ts', false)).toBeUndefined()
  })

  it('gives a folder the most important status in it, without the ignored paths', () => {
    expect(pathStatus(changes, 'src', true)).toBe('conflict')
    expect(pathStatus(changes, 'src/deep', true)).toBe('conflict')
    expect(pathStatus(changes, '', true)).toBe('conflict')
    expect(pathStatus([{ path: 'x.log', status: 'ignored' }], '', true)).toBe(
      undefined,
    )
  })

  it('gives a folder that git reports as a whole, and each path in it, its status', () => {
    expect(pathStatus(changes, 'dist', true)).toBe('ignored')
    expect(pathStatus(changes, 'dist/index.js', false)).toBe('ignored')
    expect(pathStatus(changes, 'scratch/notes', true)).toBe('untracked')
    expect(pathStatus(changes, 'scratch/a.md', false)).toBe('untracked')
  })

  it('gives a folder the status that git reports at its own path, as for a submodule', () => {
    const submodule: Changed[] = [
      { path: 'vendor/library', status: 'modified' },
    ]
    expect(pathStatus(submodule, 'vendor/library', true)).toBe('modified')
    expect(pathStatus(submodule, 'vendor', true)).toBe('modified')
  })

  it('lets a change in a folder that git reports as a whole win over that folder', () => {
    for (const whole of ['untracked', 'ignored'] as const) {
      const removed: Changed[] = [
        { path: 'dir/file', status: 'deleted' },
        { path: 'dir/', status: whole },
      ]
      expect(pathStatus(removed, 'dir', true)).toBe('deleted')
      expect(pathStatus(removed, 'dir/file', false)).toBe('deleted')
      expect(pathStatus(removed, 'dir/other', false)).toBe(whole)
      expect(pathStatus(removed, '', true)).toBe('deleted')
    }
  })

  it('has no status before the status is read', () => {
    expect(pathStatus(undefined, 'src', true)).toBeUndefined()
  })
})
