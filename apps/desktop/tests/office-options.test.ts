import { describe, expect, it, vi } from 'vitest'
import {
  loadOffice,
  officeOptions,
} from '@/pages/workbench/ui/file/office-options'

describe('Office preview lifetime', () => {
  it('transfers a copy and closes the reader when the tab hides', async () => {
    const abort = new AbortController()
    const source = new Uint8Array([0, 1, 2, 3])
    const destroy = vi.fn()
    await loadOffice(source.subarray(1, 3), abort.signal, async (bytes) => {
      const sent = structuredClone(bytes, { transfer: [bytes] })
      expect(new Uint8Array(sent)).toEqual(new Uint8Array([1, 2]))
      return { destroy }
    })
    expect(source).toEqual(new Uint8Array([0, 1, 2, 3]))
    expect(destroy).not.toHaveBeenCalled()
    abort.abort()
    expect(destroy).toHaveBeenCalledTimes(1)
  })
  it('closes a late result and never starts a cancelled open', async () => {
    const abort = new AbortController()
    const destroy = vi.fn()
    const load = vi.fn(async () => ({ destroy }))
    const start = () => loadOffice(new Uint8Array(), abort.signal, load)
    const pending = start()
    abort.abort()
    await expect(pending).rejects.toBe(abort.signal.reason)
    await expect(start()).rejects.toBe(abort.signal.reason)
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
  })
  it('keeps policy, encryption and invalid data errors distinct', async () => {
    const request = (error: unknown) =>
      loadOffice(new Uint8Array(), new AbortController().signal, async () => {
        throw error
      })
    await expect(
      request(new Error('Worker error: The Office worker has no policy.')),
    ).rejects.toThrow('worker content policy')
    await expect(request({ code: 'unsupported-encryption' })).rejects.toThrow(
      'Encrypted documents',
    )
    await expect(request(new Error('failed'))).rejects.toThrow('preview limit')
    expect(officeOptions().resourceLimits.maxTotalInflatedBytes).toBe(
      64 * 1024 * 1024,
    )
  })
})
