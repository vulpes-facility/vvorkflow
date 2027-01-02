import { describe, expect, it, vi } from 'vitest'
import { locatePath } from '@/pages/workbench/model/file-links'
import { looseFile } from '@/pages/workbench/model/files'
import { remoteLooseFiles } from '@/pages/workbench/model/remote-loose-files'
import type { LocateLinks } from '@/shared/api'

const gone = new Error('The engine has no such token.')

/**
 * An engine whose files have a text and a real path by the path of a link.
 * A token holds until the connection ends (`disconnect`).
 */
function engine(files: Record<string, { text: string; real?: string }>) {
  let tokens = new Map<string, string>()
  let count = 0
  const fileOf = (token: string) => {
    const path = tokens.get(token)
    const file = path === undefined ? undefined : files[path]
    if (path === undefined || !file) throw gone
    return { text: file.text, path: file.real ?? path }
  }
  const locate = vi.fn<LocateLinks>(async ({ paths }) =>
    paths.map((path) => {
      if (!files[path]) return { kind: 'none' }
      const token = `t${++count}`
      tokens.set(token, path)
      return { kind: 'loose', token, name: 'notes.md' }
    }),
  )
  const close = vi.fn(async (token: string) => void tokens.delete(token))
  const source = remoteLooseFiles({
    locate,
    gone: (error) => error === gone,
    open: async (token) => fileOf(token).path,
    close,
    read: async (token) => ({ text: fileOf(token).text, version: 'v1' }),
    readRange: async (token, { offset, length, revision }) => {
      const bytes = new TextEncoder().encode(fileOf(token).text)
      return {
        bytes: bytes.slice(offset, offset + length),
        size: bytes.length,
        revision: revision ?? token,
      }
    },
    mediaUrl: async (token, name) => `${fileOf(token).path}?${token}&${name}`,
  })
  async function open(path: string) {
    const found = await locatePath(locate, path, [])
    if (found.kind !== 'loose') throw new Error('No link.')
    await source.open(found.token)
    return found.token
  }
  const disconnect = () => {
    tokens = new Map()
  }
  return { files, source, locate, close, open, disconnect }
}

describe('the files outside the worktrees of a remote engine', () => {
  it('only reads a file, with its token', async () => {
    const { source, open, locate } = engine({ '/a.md': { text: 'one' } })
    const tab = await open('/a.md')
    expect(looseFile(source, tab, 'a.md').write).toBeUndefined()
    expect(await source.read(tab)).toMatchObject({ text: 'one' })
    expect(await source.mediaUrl(tab, 'a.md')).toBe('/a.md?t1&a.md')
    expect(locate).toHaveBeenCalledOnce()
  })

  it('renews a range read after disconnect while keeping the requested part', async () => {
    const { source, open, locate, disconnect } = engine({
      '/log': { text: 'abc' },
    })
    const tab = looseFile(source, await open('/log'), 'log')
    disconnect()
    const part = await tab.readRange!({ offset: 1, length: 1, revision: 'old' })
    expect(part).toEqual({ bytes: Uint8Array.of(98), size: 3, revision: 'old' })
    expect(locate).toHaveBeenCalledTimes(2)
  })

  it('finds its file again after the connection ended, once for the reads of a tab', async () => {
    const { source, open, locate, disconnect, close, files } = engine({
      '/a.md': { text: 'one' },
    })
    const tab = await open('/a.md')
    disconnect()
    files['/a.md'] = { text: 'two' }
    const reads = await Promise.all([source.read(tab), source.read(tab)])
    expect(reads).toMatchObject([{ text: 'two' }, { text: 'two' }])
    expect(locate).toHaveBeenCalledTimes(2)
    expect(locate).toHaveBeenLastCalledWith({
      base: { kind: 'terminal' },
      paths: ['/a.md'],
      worktrees: [],
      outside: true,
    })
    await source.close(tab)
    expect(close).toHaveBeenLastCalledWith('t2')
  })

  it('tells why a tab ended when the engine finds no file at its path, or another place', async () => {
    const { source, open, disconnect, files } = engine({
      '/a.md': { text: 'one' },
    })
    const tab = await open('/a.md')
    disconnect()
    delete files['/a.md']
    await expect(source.read(tab)).rejects.toBe(gone)
    files['/a.md'] = { text: 'other', real: '/b.md' }
    await expect(source.read(tab)).rejects.toBe(gone)
    // The next read finds a file that is back.
    files['/a.md'] = { text: 'back' }
    expect(await source.read(tab)).toMatchObject({ text: 'back' })
  })

  it('closes the new token of a tab that closed during the search', async () => {
    const { source, open, disconnect, close, locate } = engine({
      '/a.md': { text: 'one' },
    })
    const tab = await open('/a.md')
    disconnect()
    let answer = () => {}
    const find = locate.getMockImplementation()!
    locate.mockImplementationOnce(async (links) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return find(links)
    })
    const read = source.read(tab)
    await vi.waitFor(() => expect(locate).toHaveBeenCalledTimes(2))
    await source.close(tab)
    expect(close.mock.calls).toEqual([['t1']])
    answer()
    await expect(read).rejects.toBe(gone)
    expect(close.mock.calls).toEqual([['t1'], ['t2']])
  })

  it('looks up no path for another error', async () => {
    const { locate } = engine({})
    const failed = new Error('The engine does not answer.')
    const source = remoteLooseFiles({
      locate,
      gone: (error) => error === gone,
      open: async () => '/a.md',
      close: async () => {},
      read: () => Promise.reject(failed),
      mediaUrl: async () => '',
    })
    await source.open('t')
    await expect(source.read('t')).rejects.toBe(failed)
    expect(locate).not.toHaveBeenCalled()
  })
})
