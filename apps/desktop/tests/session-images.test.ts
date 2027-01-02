import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  maxPasteImageBytes,
  pasteSessionImage,
} from '../src/shared/api/session-images'

// Keep the generated protocol parser and the actual IPC request format.
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }))

const session = 'test-pty'
const upload = 'ticket'
const path = '/tmp/example.png'
const platform = 'linux'
const first = { upload, received: 3, platform }
const last = { upload, received: 6, platform, path }
const picture = new Blob(['123456'])
function paste() {
  const controller = new AbortController()
  const confirm = vi.fn(() => "'" + path + "'")
  const progress = vi.fn()
  const send = (png = picture) =>
    pasteSessionImage(session, png, {
      signal: controller.signal,
      progress,
      confirm,
    })
  return { controller, confirm, progress, send }
}
function requests() {
  return invoke.mock.calls.map(([, args]) => args.request)
}
const release = { method: 'session.finishImage', params: { session, upload } }

describe('an image for a terminal', () => {
  beforeEach(() => {
    invoke.mockReset()
  })

  it('resumes at the acknowledged byte after a short write and confirms once', async () => {
    invoke
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(last)
      .mockResolvedValueOnce({})
    const { send, confirm, progress } = paste()
    await send()
    expect(progress).toHaveBeenCalledWith(50)
    expect(confirm).toHaveBeenCalledWith(path, platform)
    expect(requests()).toEqual([
      {
        method: 'session.stageImage',
        params: { session, offset: 0, total: 6, data: btoa('123456') },
      },
      {
        method: 'session.stageImage',
        params: { session, offset: 3, total: 6, data: btoa('456'), upload },
      },
      {
        method: 'session.finishImage',
        params: { session, upload, text: "'" + path + "'" },
      },
    ])
  })

  it('checks the byte limit before sending any part', async () => {
    const { send } = paste()
    for (const blob of [
      new Blob(),
      new Blob([new Uint8Array(maxPasteImageBytes + 1)]),
    ])
      await expect(send(blob)).rejects.toThrow('16 MiB')
    expect(invoke).not.toHaveBeenCalled()
  })

  for (const [reason, answer] of [
    ['no progress', first],
    ['past the end', { ...last, received: 7 }],
    ['early path', { ...last, received: 4 }],
    ['missing path', { ...first, received: 6 }],
    ['changed upload', { ...last, upload: 'another' }],
    ['invalid platform', { ...last, platform: 'unknown' }],
  ] as const)
    it('disposes of the original upload on ' + reason, async () => {
      invoke
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(answer)
        .mockResolvedValueOnce({})
      const { send, confirm } = paste()
      await expect(send()).rejects.toThrow()
      expect(confirm).not.toHaveBeenCalled()
      expect(requests().slice(2)).toEqual([release])
    })

  it('releases a late reply after cancellation even on the last part', async () => {
    const { send, controller, confirm } = paste()
    invoke
      .mockImplementationOnce(async () => {
        controller.abort()
        return last
      })
      .mockResolvedValue({})
    await expect(send()).rejects.toMatchObject({ name: 'AbortError' })
    expect(confirm).not.toHaveBeenCalled()
    expect(requests().slice(1)).toEqual([release])
  })

  it('discards a staged image if the terminal lost focus', async () => {
    const { send, confirm } = paste()
    confirm.mockImplementationOnce(() => {
      throw new Error('blur')
    })
    invoke.mockResolvedValueOnce(last).mockResolvedValueOnce({})
    await expect(send()).rejects.toThrow('blur')
    expect(requests().slice(1)).toEqual([release])
  })

  it('does not repeat or release a confirmation after a lost reply', async () => {
    const { send } = paste()
    invoke
      .mockResolvedValueOnce(last)
      .mockRejectedValueOnce(new Error('closed'))
    await expect(send()).rejects.toThrow('closed')
    expect(requests().slice(1)).toEqual([
      {
        method: 'session.finishImage',
        params: { session, upload, text: "'" + path + "'" },
      },
    ])
  })
})
