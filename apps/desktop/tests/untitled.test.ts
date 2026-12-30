import { describe, expect, it } from 'vitest'
import type { Location } from '../src/shared/api/index.ts'
import type {
  FileText,
  WriteAnswer,
} from '../src/pages/workbench/model/files.ts'
import {
  folderOfRow,
  saveUntitled,
  untitledName,
  type UntitledWrites,
} from '../src/pages/workbench/model/untitled.ts'

describe('the names of the untitled tabs', () => {
  it('take the lowest number that no untitled tab of the window has', () => {
    expect(untitledName([])).toBe('Untitled-1')
    expect(untitledName(['Untitled-1', 'Untitled-3'])).toBe('Untitled-2')
    expect(untitledName(['Untitled-2'])).toBe('Untitled-1')
  })
})

describe('the folder that a save suggests', () => {
  it('is the selected folder, the folder of a selected file, or the root of a worktree', () => {
    expect(folderOfRow('/code/app', 'src/lib', 'folder')).toEqual({
      worktree: '/code/app',
      path: 'src/lib',
    })
    expect(folderOfRow('/code/app', 'src/lib/a.ts', 'file')).toEqual({
      worktree: '/code/app',
      path: 'src/lib',
    })
    expect(folderOfRow('/code/app', 'README.md', 'file')).toEqual({
      worktree: '/code/app',
      path: '',
    })
    for (const kind of ['worktree', 'repository'] as const)
      expect(folderOfRow('/code/app', undefined, kind)).toEqual({
        worktree: '/code/app',
        path: '',
      })
  })
})

/**
 * Ports that record each call, with a file system of `disk`, in a window
 * with the worktrees of one system.
 */
function ports(
  disk: Record<string, string>,
  located: Location = { kind: 'none' },
  worktrees = ['/code/app', '/code/api'],
) {
  const calls: string[] = []
  const text = (key: string): FileText => {
    const found = disk[key]
    if (found === undefined) throw new Error(`${key} does not exist.`)
    return { text: found, version: `v:${found}` }
  }
  const writeAt = (
    key: string,
    next: string,
    expected: string,
  ): WriteAnswer => {
    if (`v:${disk[key]}` !== expected) return { conflict: true }
    disk[key] = next
    return { version: `v:${next}` }
  }
  const writes: UntitledWrites = {
    worktrees,
    files: {
      read: async (worktree, path) => {
        calls.push(`read ${worktree} ${path}`)
        return text(`${worktree}|${path}`)
      },
      write: async (worktree, path, next, expected) => {
        calls.push(`write ${worktree} ${path}`)
        return writeAt(`${worktree}|${path}`, next, expected)
      },
      create: async (worktree, path, next) => {
        calls.push(`create ${worktree} ${path}`)
        const key = `${worktree}|${path}`
        if (disk[key] !== undefined)
          throw new Error(`${path} is there already.`)
        disk[key] = next
        return `v:${next}`
      },
    },
    loose: {
      open: async (token) => {
        calls.push(`open ${token}`)
        return '/home/me/notes.txt'
      },
      close: async (token) => void calls.push(`close ${token}`),
      read: async (token) => {
        calls.push(`read ${token}`)
        return text(token)
      },
      local: {
        write: async (token, next, expected) => {
          calls.push(`write ${token}`)
          return writeAt(token, next, expected)
        },
        create: async (path, next, worktrees) => {
          calls.push(`create ${path} ${worktrees.length}`)
          disk['new-token'] = next
          return { token: 'new-token', name: 'notes.txt', version: `v:${next}` }
        },
      },
    },
    locate: async ({ paths }) => {
      calls.push(`locate ${paths.join()}`)
      return [located]
    },
  }
  return { writes, calls, disk }
}

describe('the save of an untitled tab', () => {
  it('makes a new file of the worktree of the name dialog, never over a file that is there', async () => {
    const { writes, calls, disk } = ports({ '/code/app|a.txt': 'old' })
    await expect(
      saveUntitled('new', { worktree: '/code/app', path: 'b.txt' }, writes),
    ).resolves.toEqual({ worktree: '/code/app', path: 'b.txt' })
    expect(disk['/code/app|b.txt']).toBe('new')
    await expect(
      saveUntitled('new', { worktree: '/code/app', path: 'a.txt' }, writes),
    ).rejects.toThrow('a.txt is there already.')
    expect(disk['/code/app|a.txt']).toBe('old')
    expect(calls).toEqual(['create /code/app b.txt', 'create /code/app a.txt'])
  })

  it('writes over a file of a worktree that the save dialog replaced, at the version of a new read', async () => {
    const { writes, calls, disk } = ports(
      { '/code/app|src/a.txt': 'old' },
      {
        kind: 'worktree',
        worktree: '/code/app',
        path: 'src/a.txt',
        entry: 'file',
      },
    )
    await expect(
      saveUntitled('new', { chosen: '/code/app/src/a.txt' }, writes),
    ).resolves.toEqual({ worktree: '/code/app', path: 'src/a.txt' })
    expect(disk['/code/app|src/a.txt']).toBe('new')
    expect(calls).toEqual([
      'locate /code/app/src/a.txt',
      'read /code/app src/a.txt',
      'write /code/app src/a.txt',
    ])
  })

  it('makes a new file of a worktree at a path of the save dialog where the engine finds no file', async () => {
    const { writes, calls } = ports(
      {},
      { kind: 'missing', worktree: '/code/app', path: 'docs/b.txt' },
    )
    await expect(
      saveUntitled('new', { chosen: '/code/app/docs/b.txt' }, writes),
    ).resolves.toEqual({ worktree: '/code/app', path: 'docs/b.txt' })
    expect(calls).toEqual([
      'locate /code/app/docs/b.txt',
      'create /code/app docs/b.txt',
    ])
  })

  it('writes over a file outside the worktrees through its token, and ends the token after a failure', async () => {
    const { writes, calls, disk } = ports(
      { token: 'old' },
      { kind: 'loose', token: 'token', name: 'notes.txt' },
    )
    await expect(
      saveUntitled('new', { chosen: '/home/me/notes.txt' }, writes),
    ).resolves.toEqual({ loose: 'token', path: '/home/me/notes.txt' })
    expect(disk.token).toBe('new')
    expect(calls).toEqual([
      'locate /home/me/notes.txt',
      'open token',
      'read token',
      'write token',
    ])

    calls.length = 0
    delete disk.token
    await expect(
      saveUntitled('new', { chosen: '/home/me/notes.txt' }, writes),
    ).rejects.toThrow('token does not exist.')
    expect(calls).toEqual([
      'locate /home/me/notes.txt',
      'open token',
      'read token',
      'close token',
    ])
  })

  it('makes a new file outside the worktrees with the one request that makes it', async () => {
    const { writes, calls } = ports({}, { kind: 'none' }, ['C:\\work\\web'])
    await expect(
      saveUntitled('new', { chosen: '\\\\?\\D:\\notes\\notes.txt' }, writes),
    ).resolves.toEqual({ loose: 'new-token', path: 'D:\\notes\\notes.txt' })
    expect(calls).toEqual([
      'locate \\\\?\\D:\\notes\\notes.txt',
      'create \\\\?\\D:\\notes\\notes.txt 1',
    ])
  })

  it('writes nothing while the engine does not know what is at the path', async () => {
    const { writes, calls } = ports({}, { kind: 'late' })
    const chosen = '/home/me/notes.txt'
    await expect(saveUntitled('new', { chosen }, writes)).rejects.toThrow(
      'The search for /home/me/notes.txt took too long.',
    )
    expect(calls).toEqual(['locate /home/me/notes.txt'])
  })

  it('writes through the token of a tab of the file that is open', async () => {
    const { writes, calls } = ports({ kept: 'old' })
    const result = await saveUntitled(
      'new',
      { chosen: '/home/me/notes.txt' },
      {
        ...writes,
        keptToken: (path) =>
          path === '/home/me/notes.txt' ? 'kept' : undefined,
      },
    )
    expect(result).toEqual({ loose: 'kept', path: '/home/me/notes.txt' })
    expect(calls).toEqual(['read kept', 'write kept'])
  })

  it('refuses a folder, and a file outside the worktrees with no way to make it', async () => {
    const folder = ports(
      {},
      { kind: 'worktree', worktree: '/code/app', path: 'src', entry: 'folder' },
    )
    await expect(
      saveUntitled('new', { chosen: '/code/app/src' }, folder.writes),
    ).rejects.toThrow('/code/app/src is a folder.')
    const remote = ports({})
    await expect(
      saveUntitled(
        'new',
        { chosen: '/home/me/notes.txt' },
        { ...remote.writes, loose: undefined, locate: undefined },
      ),
    ).rejects.toThrow('Save notes.txt in an open folder of the workspace.')
  })
})
