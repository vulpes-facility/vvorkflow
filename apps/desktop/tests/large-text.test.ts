import { describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { EngineRequestError } from '@/shared/api'
import {
  fileQuery,
  type ReadRange,
  type TabFile,
} from '@/pages/workbench/model/files'
import {
  FileChanged,
  OutsideFile,
  NotText,
  PART_SIZE,
  readTextPart,
} from '@/pages/workbench/model/large-text'

const encode = (text: string) => new TextEncoder().encode(text)
const range = (data: Uint8Array, rev = 'v1') =>
  vi.fn<ReadRange>(async ({ offset, length, revision }) => {
    if (revision !== undefined && revision !== rev)
      throw new FileChanged('Changed')
    if (offset > data.length) throw new OutsideFile()
    return {
      bytes: data.slice(offset, offset + length),
      size: data.length,
      revision: rev,
    }
  })

describe('the large file reader', () => {
  it('caches the refusal and checks only the size until a log gets small again', async () => {
    const client = new QueryClient()
    const readRange = vi.fn<ReadRange>(async () => ({
      bytes: new Uint8Array(),
      size: 5 * 1024 * 1024,
      revision: 'v1',
    }))
    const large = { tooLarge: 'Big file' }
    const read = vi.fn<TabFile['read']>().mockResolvedValue(large)
    const options = fileQuery('local', { key: ['one'], read, readRange })
    expect(await client.fetchQuery(options)).toEqual({ tooLarge: 'Big file' })
    expect(await client.fetchQuery(options)).toEqual({
      tooLarge: 'Big file',
      revision: 'v1',
    })
    expect(readRange).toHaveBeenCalledWith({ offset: 0, length: 0 })
    expect(read).toHaveBeenCalledTimes(1)
    readRange.mockResolvedValueOnce({
      bytes: new Uint8Array(),
      size: 2,
      revision: 'v2',
    })
    const text = { text: 'ok', version: '2' }
    read.mockResolvedValueOnce(text)
    expect(await client.fetchQuery(options)).toEqual(text)
    await expect(client.fetchQuery(options)).rejects.toThrow(/previous version/)
    expect(client.getQueryData(options.queryKey)).toEqual(text)
    client.clear()
  })

  it('keeps other failures and a source without a range port on the normal error path', async () => {
    const client = new QueryClient()
    const readRange = range(encode('test'))
    for (const error of [
      new EngineRequestError('permissionDenied', 'File'),
      new EngineRequestError('notText', 'File'),
      new Error('File is larger than 4 MiB.'),
    ]) {
      const query = fileQuery('local', {
        key: ['x'],
        read: async () => {
          throw error
        },
        readRange,
      })
      await expect(client.fetchQuery(query)).rejects.toBe(error)
    }
    await expect(
      client.fetchQuery(
        fileQuery('local', {
          key: ['x'],
          read: async () => ({ tooLarge: 'File' }),
        }),
      ),
    ).rejects.toThrow('File')
    client.clear()
  })

  it('keeps UTF-8, CRLF, BOM and a long line intact at every split and in both directions', async () => {
    for (const value of ['\r\n', 'é', '한', '🦊', '\ufeff']) {
      const length = encode(value).length
      for (let cut = 0; cut <= length; cut++) {
        const source =
          '\ufeff' +
          'a'.repeat(PART_SIZE - 3 - cut) +
          value +
          'b'.repeat(PART_SIZE + cut - length) +
          '끝'
        const data = encode(source)
        const read = range(data)
        const a = await readTextPart(read, 0)
        const c = await readTextPart(read, 2, a.revision)
        const b = await readTextPart(read, 1, a.revision)
        expect(a.start).toBe(0)
        expect(a.end).toBe(b.start)
        expect(b.end).toBe(c.start)
        expect(c.end).toBe(data.length)
        expect(c.content).toBe('끝')
        expect(a.content.endsWith('\r')).toBe(false)
        expect(a.content + b.content + c.content).toBe(source)
        expect(await readTextPart(read, 0, c.revision)).toEqual(a)
        expect(
          read.mock.calls.every(([record]) => record.length <= PART_SIZE + 4),
        ).toBe(true)
      }
    }
  })

  it('keeps the last complete character on the last part if the extra byte ends a character', async () => {
    const read = range(encode('a'.repeat(PART_SIZE - 3) + '🦊'))
    const last = await readTextPart(read, 1)
    expect(last.content).toBe('🦊')
    expect(last.start).toBe(PART_SIZE - 3)
    expect(last.count).toBe(2)
    const exact = await readTextPart(range(encode('a'.repeat(PART_SIZE))), 0)
    expect(exact.count).toBe(1)
    expect(exact.end).toBe(exact.size)
  })

  it('refuses NUL, malformed scalar values and truncated UTF-8, even on the boundary', async () => {
    for (const invalid of [
      [0],
      [0xf0, 0x9f],
      [0xc0, 0xa0],
      [0xff],
      [0x80, 0x80, 0x80, 0x80],
    ]) {
      const data = new Uint8Array(PART_SIZE + invalid.length - 1).fill(65)
      data.set(invalid, PART_SIZE - 1)
      const read = range(data)
      const results = await Promise.allSettled(
        Array.from({ length: Math.ceil(data.length / PART_SIZE) }, (_, i) =>
          readTextPart(read, i),
        ),
      )
      expect(
        results.some(
          (item) =>
            item.status === 'rejected' && item.reason instanceof NotText,
        ),
      ).toBe(true)
    }
  })

  it('pins the revision until an explicit reload and clamps a position after truncation', async () => {
    const old = await readTextPart(
      range(new Uint8Array(PART_SIZE * 3).fill(65)),
      2,
    )
    const newFile = range(encode('new'), 'v2')
    await expect(readTextPart(newFile, 1, old.revision)).rejects.toBeInstanceOf(
      FileChanged,
    )
    expect(newFile).toHaveBeenCalledOnce()
    const after = await readTextPart(newFile, old.index)
    expect(after).toMatchObject({
      index: 0,
      count: 1,
      content: 'new',
      revision: 'v2',
    })
    expect(newFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 0, revision: undefined }),
    )
    expect((await readTextPart(range(encode('')), 1)).content).toBe('')
  })

  it('reads a fresh part even if the file grows between every request', async () => {
    let size = PART_SIZE * 65
    const growing = vi.fn<ReadRange>(async ({ offset, length, revision }) => {
      size += 40
      if (revision !== undefined) throw new Error('stale request')
      return {
        bytes: new Uint8Array(Math.min(length, size - offset)).fill(65),
        size,
        revision: String(size),
      }
    })
    const part = await readTextPart(growing, 40)
    expect(growing).toHaveBeenCalledOnce()
    expect(part).toMatchObject({ index: 40, size: PART_SIZE * 65 + 40 })
  })

  it('finds the new end even when a log rotates and keeps growing', async () => {
    let size = PART_SIZE * 10
    const read = vi.fn<ReadRange>(async ({ offset, length, revision }) => {
      size += 40
      if (revision) throw new FileChanged()
      if (offset > size) throw new OutsideFile()
      return {
        bytes: new Uint8Array(Math.min(length, size - offset)).fill(65),
        revision: String(size),
        size,
      }
    })
    const tail = await readTextPart(read, 7, undefined, true)
    expect(tail).toMatchObject({ index: 10, end: size, size })
    expect(read).toHaveBeenCalledTimes(2)
    size = PART_SIZE * 3
    const rotated = await readTextPart(read, 10, undefined, true)
    expect(rotated).toMatchObject({ index: 3, end: size, size })
    expect(read).toHaveBeenCalledTimes(5)
    const conflict = vi.fn<ReadRange>(async () => {
      throw new FileChanged()
    })
    await expect(readTextPart(conflict, 42)).rejects.toBeInstanceOf(FileChanged)
    expect(conflict).toHaveBeenCalledTimes(3)
  })

  it('stops chasing a fast log after three complete parts', async () => {
    let size = PART_SIZE
    const read = vi.fn<ReadRange>(async ({ length }) => {
      size += PART_SIZE
      return {
        bytes: new Uint8Array(length).fill(65),
        size,
        revision: String(size),
      }
    })
    const part = await readTextPart(read, 0, undefined, true)
    expect(part).toMatchObject({ index: 2, count: 4, size })
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('refuses unsafe offsets and partial engine answers', async () => {
    const read = range(encode('small'))
    for (const index of [-1, 2.5, Number.MAX_SAFE_INTEGER])
      await expect(readTextPart(read, index)).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
    await expect(
      readTextPart(
        async () => ({ bytes: encode('a'), size: 32, revision: '1' }),
        0,
      ),
    ).rejects.toThrow()
  })
})
