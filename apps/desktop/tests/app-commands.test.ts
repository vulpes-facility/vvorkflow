import { beforeEach, describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    onmessage?: (data: unknown) => void
  },
}))
const { EngineRequestError, readDocument, openLink } =
  await import('../src/shared/api/engine.ts')
const { openPage, navigatePage } = await import('../src/shared/api/browser.ts')
const { agentHome } = await import('../src/shared/api/agent-home.ts')
const { deviceAccess } = await import('../src/shared/api/access.ts')
const { draftCount } = await import('../src/pages/android/api/computers.ts')

beforeEach(() => {
  invoke.mockReset()
})

const bounds = { x: 0, y: 0, width: 10, height: 10 }

describe('the commands of the app core', () => {
  it('keep the code and the message of each refusal', async () => {
    const calls: [string, () => Promise<unknown>][] = [
      ['notFound', () => readDocument('/code', 'missing.pdf')],
      ['invalidArgument', () => openLink('file:///etc/passwd')],
      ['failedPrecondition', () => openPage('tab', 'https://a.test', bounds)],
      ['notFound', () => agentHome.read('~/gone.md')],
      ['unavailable', () => deviceAccess.change({ action: 'read' })],
      ['permissionDenied', () => draftCount('pc')],
    ]
    for (const [code, call] of calls) {
      invoke.mockRejectedValueOnce({ code, message: `refused: ${code}` })
      const refused = await call().catch((error: unknown) => error)
      expect(refused).toBeInstanceOf(EngineRequestError)
      expect(refused).toMatchObject({ code, message: `refused: ${code}` })
    }
  })

  it('give `invalidResponse` with the text of a value that is no refusal', async () => {
    invoke.mockRejectedValueOnce('The IPC closed.')
    await expect(readDocument('/code', 'a.pdf')).rejects.toMatchObject({
      code: 'invalidResponse',
      message: 'The IPC closed.',
    })
  })

  it('parse each answer', async () => {
    invoke.mockResolvedValueOnce(new Uint8Array([37, 80, 68, 70]).buffer)
    expect(await readDocument('/code', 'a.pdf')).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    )
    invoke.mockResolvedValueOnce('https://a.test/')
    expect(await navigatePage('tab', 'a.test')).toBe('https://a.test/')
    invoke.mockResolvedValueOnce(42)
    await expect(navigatePage('tab', 'a.test')).rejects.toMatchObject({
      code: 'invalidResponse',
    })
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      'read_document',
      'browser_navigate',
      'browser_navigate',
    ])
  })
})
