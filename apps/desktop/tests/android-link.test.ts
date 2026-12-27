import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri. Behind it, a fake app core of the
// phone and a PC, on the clock of Vitest.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    onmessage?: (data: ArrayBuffer) => void
  },
}))
const { connect } = await import('@/pages/android/api/computers')

const welcome = { protocol: 21, root: '/code', permissions: ['files.read'] }

/**
 * The app core of the phone: `hello` answers, fails while the network is
 * down (`unavailable`), or gets the refusal of the PC (`failedPrecondition`).
 */
function phone() {
  const state = {
    answer: 'welcome' as 'welcome' | 'down' | 'refused',
    hellos: 0,
  }
  let channel: { onmessage?: (data: ArrayBuffer) => void } | undefined
  invoke.mockImplementation(async (command: string, args) => {
    if (command === 'pc_connect') return welcome
    if (command === 'stream') {
      channel = args.channel
      return
    }
    if (command !== 'request' || args.request.method !== 'hello') return {}
    state.hellos++
    if (state.answer === 'down')
      throw { code: 'unavailable', message: 'Cannot connect to the PC.' }
    if (state.answer === 'refused')
      throw {
        code: 'failedPrecondition',
        message: 'The protocols differ: client 21, engine 22. Update this app.',
      }
    return welcome
  })
  const closed = () => {
    const json = new TextEncoder().encode(
      JSON.stringify({ event: 'connection.closed', params: {} }),
    )
    const batch = new Uint8Array(4 + json.byteLength)
    new DataView(batch.buffer).setUint32(0, json.byteLength)
    batch.set(json, 4)
    channel!.onmessage!(batch.buffer)
  }
  return { state, closed }
}

const pc = { name: 'Studio', address: 'studio.local:7000', id: 'pc' }
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
})
afterEach(() => {
  vi.useRealTimers()
  invoke.mockReset()
})

describe('the link of the phone to a PC after the connection ends', () => {
  it('waits while the PC cannot be reached, and restores when it answers', async () => {
    const core = phone()
    const connection = await connect(pc)
    const restored = vi.fn()
    connection.link.onRestored(restored)

    core.state.answer = 'down'
    core.closed()
    await advance(20_000)
    expect(connection.recovery.reconnecting()).toBe(true)
    expect(connection.link.snapshot().refused).toBeUndefined()
    expect(core.state.hellos).toBeGreaterThan(3)

    core.state.answer = 'welcome'
    await advance(10_000)
    expect(connection.recovery.reconnecting()).toBe(false)
    expect(restored).toHaveBeenCalledOnce()
  })

  it('stops at a PC of another protocol and keeps its refusal with both versions', async () => {
    const core = phone()
    const connection = await connect(pc)
    const restored = vi.fn()
    connection.link.onRestored(restored)

    core.state.answer = 'refused'
    core.closed()
    await advance(0)
    const probes = core.state.hellos
    await advance(60_000)
    expect(core.state.hellos).toBe(probes)
    expect(connection.recovery.reconnecting()).toBe(false)
    expect(connection.link.snapshot().refused).toMatchObject({
      code: 'failedPrecondition',
      message: 'The protocols differ: client 21, engine 22. Update this app.',
    })
    expect(restored).not.toHaveBeenCalled()

    // Retry opens the connection again, which ends with `connection.closed`.
    core.state.answer = 'welcome'
    core.closed()
    await advance(0)
    expect(connection.link.snapshot().refused).toBeUndefined()
    expect(restored).toHaveBeenCalledOnce()
  })
})
