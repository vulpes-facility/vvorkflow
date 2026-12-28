import { describe, expect, it, vi } from 'vitest'
import { createEmitter, createStore } from '@/shared/lib/state/emitter'

describe('the emitter', () => {
  it('calls each listener once, in the order of its subscription', () => {
    const emitter = createEmitter<[value: number]>()
    const calls: string[] = []
    const first = (value: number) => calls.push(`first ${value}`)
    emitter.subscribe(first)
    emitter.subscribe(first)
    const stop = emitter.subscribe((value) => calls.push(`second ${value}`))
    emitter.emit(1)
    stop()
    emitter.emit(2)
    expect(calls).toEqual(['first 1', 'second 1', 'first 2'])
    expect(emitter.size()).toBe(1)
    emitter.clear()
    expect(emitter.size()).toBe(0)
  })

  it('skips a listener that an earlier listener removes during a call', () => {
    const emitter = createEmitter()
    const later = vi.fn()
    let stop = () => {}
    emitter.subscribe(() => stop())
    stop = emitter.subscribe(later)
    emitter.emit()
    expect(later).not.toHaveBeenCalled()
  })
})

describe('the store', () => {
  it('tells its listeners only of another value', () => {
    const store = createStore(1)
    const changed = vi.fn()
    store.subscribe(changed)
    store.set(1)
    expect(changed).not.toHaveBeenCalled()
    store.set((last) => last + 1)
    expect(store.get()).toBe(2)
    expect(changed).toHaveBeenCalledTimes(1)
  })
})
