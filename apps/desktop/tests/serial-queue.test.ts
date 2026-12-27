import { describe, expect, it } from 'vitest'
import { serialQueue } from '@/shared/lib'

function later() {
  let resolve!: (value: string) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<string>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('a serial queue', () => {
  it('starts each task after the earlier one ends, also after a failure', async () => {
    const queue = serialQueue()
    const started: string[] = []
    const first = later()
    const second = later()
    const one = queue.run(() => {
      started.push('one')
      return first.promise
    })
    const two = queue.run(() => {
      started.push('two')
      return second.promise
    })
    const three = queue.run(async () => {
      started.push('three')
      return 'c'
    })
    await Promise.resolve()
    expect(started).toEqual(['one'])
    expect(queue.busy).toBe(true)
    first.reject(new Error('no'))
    await expect(one).rejects.toThrow('no')
    await Promise.resolve()
    expect(started).toEqual(['one', 'two'])
    second.resolve('b')
    await expect(two).resolves.toBe('b')
    await expect(three).resolves.toBe('c')
    expect(started).toEqual(['one', 'two', 'three'])
    await Promise.resolve()
    expect(queue.busy).toBe(false)
  })
})
