import { describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri, which the hub does not reach here.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { SessionHub, EngineRequestError } = await import('@/shared/api')

const info = {
  id: '5f0c2a9e41b7d386',
  title: 'zsh',
  folder: '/code/app',
  columns: 80,
  rows: 24,
}

/** The requests that the hub sends, in their order. */
function recorder() {
  const sent: string[] = []
  const acknowledged: number[] = []
  let refuseAttach: Error | undefined
  const requests = {
    attach: async (session: string) => {
      sent.push(`attach ${session}`)
      if (refuseAttach) throw refuseAttach
    },
    detach: async (session: string) => void sent.push(`detach ${session}`),
    hide: async (session: string) => void sent.push(`hide ${session}`),
    write: async (session: string, data: string, binary: boolean) =>
      void sent.push(`write ${session} ${JSON.stringify(data)} ${binary}`),
    kill: async (session: string) => void sent.push(`kill ${session}`),
    clear: async (session: string) => void sent.push(`clear ${session}`),
    resize: async (session: string, columns: number, rows: number) =>
      void sent.push(`resize ${session} ${columns}x${rows}`),
    acknowledge: (bytes: number) => void acknowledged.push(bytes),
  }
  return {
    requests,
    sent,
    acknowledged,
    refuse: (error: Error) => (refuseAttach = error),
  }
}

/** A terminal that records what it got, and takes each write when told. */
function terminal() {
  const got: string[] = []
  const pending: (() => void)[] = []
  return {
    got,
    takeAll: () => pending.splice(0).forEach((done) => done()),
    sink: {
      screen: (c: number, r: number, bytes: Uint8Array, done: () => void) => {
        got.push(`screen ${c}x${r} ${bytes.length}`)
        pending.push(done)
      },
      output: (data: Uint8Array | string, done: () => void) => {
        got.push(`output ${data.length}`)
        pending.push(done)
      },
      resize: (c: number, r: number) => void got.push(`resize ${c}x${r}`),
      end: (code: number | null, signal: number | null) =>
        void got.push(`end ${code} ${signal}`),
    },
  }
}

function pendingRequest() {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const promise = new Promise<undefined>((yes, no) => {
    resolve = () => yes(undefined)
    reject = no
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the session hub', () => {
  it('starts an image after the preceding input is confirmed', async () => {
    const { requests } = recorder()
    const first = pendingRequest()
    const pasteImage = vi.fn(async () => {})
    const session = new SessionHub({
      ...requests,
      write: () => first.promise,
      pasteImage,
    }).session(info)
    session.subscribe(terminal().sink)
    session.write?.('before')
    const task = session.pasteImage!(new Blob(['png']), {
      signal: new AbortController().signal,
      progress: vi.fn(),
      confirm: vi.fn(),
    })
    await flush()
    expect(pasteImage).not.toHaveBeenCalled()
    first.resolve()
    await task
    expect(pasteImage).toHaveBeenCalledOnce()
  })

  for (const reason of ['disconnect', 'hide', 'unsubscribe', 'kill'])
    it('abandons a waiting paste on ' + reason, async () => {
      const { requests } = recorder()
      const first = pendingRequest()
      const pasteImage = vi.fn(async () => {})
      const hub = new SessionHub({
        ...requests,
        write: () => first.promise,
        pasteImage,
      })
      const session = hub.session(info)
      const sink = terminal().sink
      const stop = session.subscribe(sink)
      const controller = new AbortController()
      session.onInputReset!(() => controller.abort())
      session.write?.('first')
      const task = session.pasteImage!(new Blob(['png']), {
        signal: controller.signal,
        progress: vi.fn(),
        confirm: vi.fn(),
      })
      await flush()
      if (reason === 'disconnect') hub.closed()
      else if (reason === 'hide') session.setShown?.(sink, false)
      else if (reason === 'unsubscribe') stop()
      else void hub.kill(info.id)
      expect(controller.signal.aborted).toBe(true)
      first.resolve()
      await expect(task).rejects.toMatchObject({ name: 'AbortError' })
      expect(pasteImage).not.toHaveBeenCalled()
    })

  it('uses the requested history on attach and updates the running terminal', async () => {
    const { requests } = recorder()
    const attach = vi.spyOn(requests, 'attach')
    const session = new SessionHub(requests).session(info)
    session.setScrollback?.(50000)
    const sink = terminal().sink
    session.subscribe(sink)
    await flush()
    expect(attach).toHaveBeenLastCalledWith(info.id, 50000)
    session.setScrollback?.(500)
    await flush()
    expect(attach).toHaveBeenLastCalledWith(info.id, 500)
    session.setShown?.(sink, false)
    session.setShown?.(sink, true)
    await flush()
    expect(attach).toHaveBeenCalledTimes(3)
    expect(attach).toHaveBeenLastCalledWith(info.id, 500)
  })
  it('attaches while a terminal shows the session, and detaches after the last one', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    expect(hub.session(info)).toBe(session)
    const first = session.subscribe(terminal().sink)
    const second = session.subscribe(terminal().sink)
    first()
    second()
    await flush()
    expect(sent).toEqual([`attach ${info.id}`, `detach ${info.id}`])
  })

  it('keeps writes in order and combines keys while a reply is slow', async () => {
    const { requests, sent } = recorder()
    const first = pendingRequest()
    const write = vi
      .spyOn(requests, 'write')
      .mockImplementationOnce(() => first.promise)
    const session = new SessionHub(requests).session(info)
    session.write?.('a')
    await flush()
    for (const key of '한글 도 도.') session.write?.(key)
    session.write?.('\x1b[M !!', true)
    session.write?.('\r')
    await flush()
    expect(write).toHaveBeenCalledTimes(1)
    first.resolve()
    await flush()
    expect(sent).toEqual([
      `write ${info.id} "한글 도 도." false`,
      `write ${info.id} "\\u001b[M !!" true`,
      `write ${info.id} "\\r" false`,
    ])
  })

  it('does not wait for a resize to write and sends the latest size before detach', async () => {
    const { requests, sent } = recorder()
    const first = pendingRequest()
    const resize = vi
      .spyOn(requests, 'resize')
      .mockImplementationOnce(() => first.promise)
    const session = new SessionHub(requests).session(info)
    const stop = session.subscribe(terminal().sink)
    session.resize?.(90, 30)
    await flush()
    for (let columns = 91; columns <= 120; columns++)
      session.resize?.(columns, 32)
    session.write?.('ok')
    stop()
    await flush()
    expect(resize).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([`attach ${info.id}`, `write ${info.id} "ok" false`])
    first.resolve()
    await flush()
    expect(sent.slice(2)).toEqual([
      `resize ${info.id} 120x32`,
      `detach ${info.id}`,
    ])
  })

  for (const disconnect of [false, true]) {
    it(`discards pending input and requires acknowledgment after ${disconnect ? 'disconnect' : 'refusal'}`, async () => {
      const { requests } = recorder()
      const first = pendingRequest()
      const write = vi
        .spyOn(requests, 'write')
        .mockImplementationOnce(() => first.promise)
      const hub = new SessionHub(requests)
      const session = hub.session(info)
      const inputError = vi.fn()
      session.subscribe({ ...terminal().sink, inputError })
      session.write?.('한')
      await flush()
      session.write?.('secret')
      session.write?.('\r')
      if (disconnect) hub.closed()
      first.reject(new Error('refused'))
      await flush()
      expect(inputError).toHaveBeenCalledTimes(1)
      expect(inputError).toHaveBeenCalledWith(
        expect.stringContaining('10 bytes.'),
      )
      expect(inputError.mock.calls[0][0]).not.toContain('secret')
      session.write?.('x')
      await flush()
      expect(write).toHaveBeenCalledTimes(1)
      const other = vi.fn()
      session.subscribe({ ...terminal().sink, inputError: other })
      expect(other).toHaveBeenCalledWith(
        expect.stringContaining('Input paused'),
      )
      session.resumeInput?.()
      expect(inputError).toHaveBeenLastCalledWith(undefined)
      session.write?.('b')
      await flush()
      expect(write.mock.calls.map((args) => args[1])).toEqual(['한', 'b'])
    })
  }

  it('bounds unconfirmed input by UTF-8 size and does not send a suffix after end', async () => {
    const { requests } = recorder()
    const hub = new SessionHub(requests)
    const write = vi.spyOn(requests, 'write')
    const session = hub.session(info)
    const inputError = vi.fn()
    session.subscribe({ ...terminal().sink, inputError })
    await flush()
    session.write?.('한'.repeat(350000))
    expect(inputError).toHaveBeenCalledWith(
      expect.stringContaining('1050000 bytes.'),
    )
    session.resumeInput?.()
    session.write?.('x')
    hub.receive({
      event: {
        event: 'session.ended',
        params: { session: info.id, exitCode: 0, signal: null },
      },
      size: 10,
    })
    await flush()
    expect(write).not.toHaveBeenCalled()
  })

  it('passes the grid pixel size to the engine even when the grid stays the same', async () => {
    const { requests } = recorder()
    const resize = vi.spyOn(requests, 'resize')
    const session = new SessionHub(requests).session(info)
    const pixels = { width: 640, height: 384 }
    session.resize?.(info.columns, info.rows, pixels)
    await flush()
    expect(resize).toHaveBeenCalledWith(info.id, 80, 24, pixels)
  })

  it('assigns a reply to only one local sink and none for passive output', () => {
    const { requests } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const first = vi.fn()
    const second = vi.fn()
    const stop = session.subscribe({ ...terminal().sink, output: first })
    session.subscribe({ ...terminal().sink, output: second })
    const output = (passive: boolean) =>
      hub.receive({
        frame: {
          kind: 'output',
          session: info.id,
          bytes: new Uint8Array(3),
          passive,
        },
        size: 20,
      })
    output(false)
    output(true)
    stop()
    output(false)
    expect(first.mock.calls.map((call) => call[2])).toEqual([false, true])
    expect(second.mock.calls.map((call) => call[2])).toEqual([
      true,
      true,
      false,
    ])
  })

  it('acknowledges a frame when each terminal took it', () => {
    const { requests, acknowledged } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const one = terminal()
    const two = terminal()
    session.subscribe(one.sink)
    session.subscribe(two.sink)
    hub.receive({
      frame: {
        kind: 'screen',
        session: info.id,
        columns: 80,
        rows: 24,
        bytes: new Uint8Array(5),
      },
      size: 26,
    })
    one.takeAll()
    expect(acknowledged).toEqual([])
    two.takeAll()
    expect(acknowledged).toEqual([26])
    expect(one.got).toEqual(['screen 80x24 5'])
    // A frame of a session that no terminal shows is taken at once.
    hub.receive({
      frame: {
        kind: 'output',
        session: 'ffffffffffffffff',
        bytes: new Uint8Array(3),
      },
      size: 20,
    })
    expect(acknowledged).toEqual([26, 20])
  })

  it('acknowledges the frames that a terminal did not take when it stops', () => {
    const { requests, acknowledged } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    // The first terminal goes away before it takes its frames, as a
    // disposed terminal does: it never calls `done`.
    const gone = terminal()
    const kept = terminal()
    const stop = session.subscribe(gone.sink)
    session.subscribe(kept.sink)
    const output = (size: number) =>
      hub.receive({
        frame: { kind: 'output', session: info.id, bytes: new Uint8Array(3) },
        size,
      })
    output(20)
    output(30)
    kept.takeAll()
    expect(acknowledged).toEqual([])
    stop()
    expect(acknowledged).toEqual([20, 30])
    // A late `done` of the terminal that left counts for nothing.
    gone.takeAll()
    output(40)
    expect(acknowledged).toEqual([20, 30])
    kept.takeAll()
    expect(acknowledged).toEqual([20, 30, 40])
  })

  it('passes the events of a session to its terminals, and attaches again when the engine answers after the connection ends', async () => {
    const { requests, sent, acknowledged } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const shown = terminal()
    session.subscribe(shown.sink)
    hub.onEnd((id) => shown.got.push(`listener ${id}`))
    hub.receive({
      event: {
        event: 'session.resized',
        params: { session: info.id, columns: 120, rows: 40 },
      },
      size: 70,
    })
    // The end of the connection sends nothing; the restore attaches again.
    hub.closed()
    await flush()
    expect(sent).toEqual([`attach ${info.id}`])
    hub.restored()
    hub.receive({
      event: {
        event: 'session.ended',
        params: { session: info.id, exitCode: 0, signal: null },
      },
      size: 80,
    })
    await flush()
    expect(shown.got).toEqual([
      'resize 120x40',
      'end 0 null',
      `listener ${info.id}`,
    ])
    expect(acknowledged).toEqual([70, 80])
    expect(sent).toEqual([`attach ${info.id}`, `attach ${info.id}`])
    // An ended session takes no input.
    session.write?.('x')
    await flush()
    expect(sent).toHaveLength(2)
  })

  it('takes the release of the engine of a session from each new list, and keeps its object and attachment', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const shown = terminal()
    session.subscribe(shown.sink)
    expect(session.engineVersion).toBeUndefined()
    // After a handover of the primary engine, an earlier engine runs it.
    hub.closed()
    const relisted = { ...info, engineVersion: '0.20.0' }
    hub.restored([relisted])
    expect(hub.session(relisted)).toBe(session)
    expect(session.engineVersion).toBe('0.20.0')
    // A list with no release clears it.
    expect(hub.session(info)).toBe(session)
    expect(session.engineVersion).toBeUndefined()
    await flush()
    // The terminal stays attached: the restore attached it once more.
    expect(sent).toEqual([`attach ${info.id}`, `attach ${info.id}`])
  })

  it('hides the session while none of its terminals shows, and attaches again when one shows', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const [first, second, third] = [terminal(), terminal(), terminal()]
    session.subscribe(first.sink)
    session.subscribe(second.sink)
    session.setShown?.(first.sink, false)
    await flush()
    // The second terminal still shows.
    expect(sent).toEqual([`attach ${info.id}`])
    session.setShown?.(second.sink, false)
    session.setShown?.(second.sink, false)
    await flush()
    expect(sent).toEqual([`attach ${info.id}`, `hide ${info.id}`])
    // A terminal that shows brings the screen again with an attach.
    session.setShown?.(first.sink, true)
    await flush()
    expect(sent).toEqual([
      `attach ${info.id}`,
      `hide ${info.id}`,
      `attach ${info.id}`,
    ])
    // When the last terminal that shows stops, the others are hidden.
    const stop = session.subscribe(third.sink)
    session.setShown?.(first.sink, false)
    await flush()
    expect(sent).toHaveLength(3)
    stop()
    await flush()
    expect(sent).toEqual([
      `attach ${info.id}`,
      `hide ${info.id}`,
      `attach ${info.id}`,
      `hide ${info.id}`,
    ])
  })

  it('attaches again only the shown sessions of an earlier engine whose connection ended', async () => {
    const { requests, sent, acknowledged } = recorder()
    const hub = new SessionHub(requests)
    const other = { ...info, id: '9a3e5c71d20b84f6' }
    const shown = hub.session(info)
    const hidden = hub.session(other)
    const kept = hub.session({ ...info, id: '1b2c3d4e5f607182' })
    shown.subscribe(terminal().sink)
    const background = terminal()
    hidden.subscribe(background.sink)
    hidden.setShown?.(background.sink, false)
    kept.subscribe(terminal().sink)
    await flush()
    sent.length = 0
    hub.receive({
      event: {
        event: 'session.detached',
        params: { sessions: [info.id, other.id, 'a0a0a0a0a0a0a0a0'] },
      },
      size: 90,
    })
    await flush()
    expect(sent).toEqual([
      `attach ${info.id}`,
      `attach ${other.id}`,
      `hide ${other.id}`,
    ])
    expect(acknowledged).toEqual([90])
  })

  it('hides a hidden session again when the engine answers after the connection ends', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const hidden = terminal()
    session.subscribe(hidden.sink)
    session.setShown?.(hidden.sink, false)
    await flush()
    hub.closed()
    hub.restored()
    await flush()
    expect(sent).toEqual([
      `attach ${info.id}`,
      `hide ${info.id}`,
      `attach ${info.id}`,
      `hide ${info.id}`,
    ])
  })

  const finalScreen = {
    frame: {
      kind: 'screen' as const,
      session: info.id,
      columns: 80,
      rows: 24,
      bytes: new Uint8Array(5),
    },
    size: 26,
  }
  const exit = {
    event: {
      event: 'session.ended' as const,
      params: { session: info.id, exitCode: 0, signal: null },
    },
    size: 80,
  }

  it.each([true, false])(
    'skips the final screen only on the client that closes the tab (shown %s)',
    async (shown) => {
      const request = pendingRequest()
      const closing = recorder()
      const hub = new SessionHub({
        ...closing.requests,
        kill: () => request.promise,
      })
      const other = new SessionHub(recorder().requests)
      const one = terminal()
      const two = terminal()
      for (const [client, sink] of [
        [hub, one.sink],
        [other, two.sink],
      ] as const) {
        const session = client.session(info)
        session.subscribe(sink)
        session.setShown?.(sink, shown)
      }
      await flush()
      const killed = hub.kill(info.id)
      for (const client of [hub, other]) {
        client.receive(finalScreen)
        client.receive(exit)
      }
      expect(one.got).toEqual(['end 0 null'])
      expect(closing.acknowledged).toEqual([26, 80])
      expect(two.got).toEqual(['screen 80x24 5', 'end 0 null'])
      request.resolve()
      await killed
    },
  )

  it('restores a hidden terminal after a refused close and accepts a retry', async () => {
    const { requests, sent } = recorder()
    const request = pendingRequest()
    const kill = vi
      .fn()
      .mockReturnValueOnce(request.promise)
      .mockResolvedValue(undefined)
    const hub = new SessionHub({ ...requests, kill })
    const session = hub.session(info)
    const one = terminal()
    const stop = session.subscribe(one.sink)
    session.setShown?.(one.sink, false)
    await flush()
    const killed = hub.kill(info.id)
    expect(hub.kill(info.id)).toBe(killed)
    hub.receive(finalScreen)
    request.reject(new Error('refused'))
    await expect(killed).rejects.toThrow('refused')
    await flush()
    const hide = [`attach ${info.id}`, `hide ${info.id}`]
    expect(sent).toEqual([...hide, ...hide])
    hub.receive(finalScreen)
    expect(one.got).toEqual(['screen 80x24 5'])
    await hub.kill(info.id)
    hub.receive(finalScreen)
    expect(one.got).toEqual(['screen 80x24 5'])
    expect(kill).toHaveBeenCalledTimes(2)
    stop()
    await flush()
    expect(sent).toEqual([...hide, ...hide])
  })

  it('keeps a closing terminal attached until the earlier engine sends its end', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const unsubscribe = hub.session(info).subscribe(terminal().sink)
    await flush()
    await hub.kill(info.id)
    unsubscribe()
    await flush()
    expect(sent).toEqual([`attach ${info.id}`, `kill ${info.id}`])
    const ended: string[] = []
    hub.onEnd((id) => ended.push(id))
    hub.receive({
      event: {
        event: 'session.ended',
        params: { session: info.id, exitCode: 0, signal: null },
      },
      size: 80,
    })
    expect(ended).toEqual([info.id])
  })

  it('reports an end even before the session list reaches the UI', () => {
    const { requests, acknowledged } = recorder()
    const hub = new SessionHub(requests)
    const ended: string[] = []
    hub.onEnd((id) => ended.push(id))
    hub.receive({
      event: {
        event: 'session.ended',
        params: { session: info.id, exitCode: 0, signal: null },
      },
      size: 80,
    })
    expect(ended).toEqual([info.id])
    expect(acknowledged).toEqual([80])
  })

  it('forgets a session that ended once no terminal shows it', () => {
    const { requests } = recorder()
    const hub = new SessionHub(requests)
    const ended = (session: string) =>
      hub.receive({
        event: {
          event: 'session.ended',
          params: { session, exitCode: 0, signal: null },
        },
        size: 80,
      })
    // The end comes while a terminal shows it, and the terminal closes.
    const shown = hub.session(info)
    const unsubscribe = shown.subscribe(terminal().sink)
    ended(info.id)
    expect(hub.session(info)).toBe(shown)
    unsubscribe()
    expect(hub.session(info)).not.toBe(shown)
    // The end of a session that no terminal shows.
    const other = { ...info, id: '0123456789abcdef' }
    const hidden = hub.session(other)
    ended(other.id)
    expect(hub.session(other)).not.toBe(hidden)
  })

  it('forgets at the restore each session that no terminal shows and the new list does not name', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const at = (id: string) => ({ ...info, id })
    // Shown, and not listed: it stays, and its attach tells if it ended.
    const shown = hub.session(info)
    shown.subscribe(terminal().sink)
    // Not shown: one ended in the loss with no end event, one still runs.
    const gone = hub.session(at('0123456789abcdef'))
    const running = hub.session(at('fedcba9876543210'))
    await flush()
    sent.length = 0

    hub.closed()
    hub.restored([at('fedcba9876543210')])
    await flush()

    expect(sent).toEqual([`attach ${info.id}`])
    expect(hub.session(info)).toBe(shown)
    expect(hub.session(at('fedcba9876543210'))).toBe(running)
    expect(hub.session(at('0123456789abcdef'))).not.toBe(gone)
  })

  it('ends a terminal whose session ended while no terminal showed it', async () => {
    const { requests, refuse } = recorder()
    refuse(new EngineRequestError('notFound', 'The session ended.'))
    const shown = terminal()
    const hub = new SessionHub(requests)
    hub.onEnd((id) => shown.got.push(`listener ${id}`))
    hub.session(info).subscribe(shown.sink)
    await flush()
    expect(shown.got).toEqual(['end null null', `listener ${info.id}`])
  })
})

describe('clearing a session', () => {
  it('keeps the clear between writes and ignores it after the end', async () => {
    const { requests, sent } = recorder()
    const hub = new SessionHub(requests)
    const session = hub.session(info)
    const clear = vi.fn()
    session.subscribe({ ...terminal().sink, clear })
    session.write?.('a')
    session.clear?.()
    session.write?.('b')
    await flush()
    expect(sent).toEqual([
      `attach ${info.id}`,
      `write ${info.id} "a" false`,
      `clear ${info.id}`,
      `write ${info.id} "b" false`,
    ])
    expect(clear).not.toHaveBeenCalled()
    const delayed = session.clear
    hub.receive({
      event: {
        event: 'session.ended',
        params: { session: info.id, exitCode: 0, signal: null },
      },
      size: 10,
    })
    expect(session.clear).toBeUndefined()
    delayed?.()
    await flush()
    expect(sent).toHaveLength(4)
  })
  it('only clears locally on the fixed answer for an earlier engine that does not know session.clear', async () => {
    const { requests } = recorder()
    const clear = vi.fn()
    const send = vi
      .fn()
      .mockRejectedValueOnce(new EngineRequestError('permissionDenied', 'no'))
      .mockRejectedValueOnce(
        new EngineRequestError('invalidArgument', 'bad session'),
      )
      .mockRejectedValueOnce(new Error('closed'))
      .mockRejectedValueOnce(
        new EngineRequestError(
          'failedPrecondition',
          'The engine of this terminal is of an earlier version.',
        ),
      )
    const session = new SessionHub({ ...requests, clear: send }).session(info)
    session.subscribe({ ...terminal().sink, clear })
    for (let n = 0; n < 3; n++) session.clear?.()
    await flush()
    expect(clear).not.toHaveBeenCalled()
    session.clear?.()
    await flush()
    expect(clear).toHaveBeenCalledTimes(1)
  })
})
