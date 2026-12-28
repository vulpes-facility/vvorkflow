import { describe, expect, it, vi } from 'vitest'
import { createBackStack } from '../src/pages/android/model/back'

function phone() {
  const unregister = vi.fn(async () => {})
  const listen = vi.fn(async (_back: () => void) => ({ unregister }))
  const push = createBackStack(listen)
  return { push, listen, unregister, back: () => listen.mock.lastCall![0]() }
}

describe('Android Back', () => {
  it('closes a layer on the root PCs list, then returns Back to Android', async () => {
    const { push, listen, unregister, back } = phone()
    const close = vi.fn()
    const remove = push('layer', close)
    back()
    expect(close).toHaveBeenCalledOnce()
    remove()
    await Promise.resolve()
    expect(unregister).toHaveBeenCalledOnce()

    const other = vi.fn()
    const leave = push('screen', other)
    listen.mock.calls[0]![0]()
    expect(other).not.toHaveBeenCalled()
    back()
    expect(other).toHaveBeenCalledOnce()
    leave()
  })

  it('uses one listener and restores the previous screen after layers and screens close', async () => {
    const { push, listen, unregister, back } = phone()
    const calls: string[] = []
    const first = push('screen', () => calls.push('first'))
    const settings = push('layer', () => calls.push('settings'))
    const second = push('screen', () => calls.push('second'))
    const menu = push('layer', () => calls.push('menu'))
    back()
    menu()
    back()
    settings()
    back()
    second()
    back()
    expect(calls).toEqual(['menu', 'settings', 'second', 'first'])
    expect(listen).toHaveBeenCalledOnce()
    expect(unregister).not.toHaveBeenCalled()
    first()
    await Promise.resolve()
    expect(unregister).toHaveBeenCalledOnce()
  })

  it('closes licenses before Settings and leaves the connected PC open', () => {
    const { push, listen, back } = phone()
    const disconnect = vi.fn()
    const closeSettings = vi.fn()
    const closeLicenses = vi.fn()
    const leave = push('screen', disconnect)
    const settings = push('layer', closeSettings)
    const sheet = push('layer', closeLicenses)
    back()
    expect(closeLicenses).toHaveBeenCalledOnce()
    expect(closeSettings).not.toHaveBeenCalled()
    sheet()
    back()
    expect(closeSettings).toHaveBeenCalledOnce()
    expect(disconnect).not.toHaveBeenCalled()
    expect(listen).toHaveBeenCalledOnce()
    settings()
    leave()
  })

  it('keeps the visible screen active when an older screen unmounts', () => {
    const { push, back } = phone()
    const remove = push('screen', vi.fn())
    const close = vi.fn()
    const leave = push('screen', close)
    remove()
    back()
    expect(close).toHaveBeenCalledOnce()
    leave()
  })
})
