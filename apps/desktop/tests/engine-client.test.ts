import { beforeEach, describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
const {
  hello,
  authorizeEngine,
  listEngines,
  listProjects,
  browseEngineFolder,
  openEngineFolder,
  openWorkspace,
  openExternalTerminal,
  openFolder,
  readStatus,
  searchText,
  writeSettings,
  EngineRequestError,
  PROTOCOL_VERSION,
} = await import('../src/shared/api/engine.ts')

// A hook that returns a function gets it called as a cleanup, so return nothing.
beforeEach(() => {
  invoke.mockReset()
})

describe('the engine client', () => {
  it('requests the projects root or an entry of an open worktree for the external terminal', async () => {
    invoke.mockResolvedValue(null)
    await openExternalTerminal()
    await openExternalTerminal('/code/app')
    await openExternalTerminal('/code/app', 'src/a folder')
    expect(invoke.mock.calls).toEqual([
      ['open_external_terminal', { folder: 'projectsRoot' }],
      [
        'open_external_terminal',
        { folder: { entry: { worktree: '/code/app', path: '' } } },
      ],
      [
        'open_external_terminal',
        { folder: { entry: { worktree: '/code/app', path: 'src/a folder' } } },
      ],
    ])
  })

  it('reports and retries an unavailable credential using only the engine id', async () => {
    const list = {
      current: null,
      engines: [{ id: '1', name: 'Host', address: 'localhost:9000' }],
      unavailableCredentials: ['1'],
      openEngines: ['1'],
      remoteEnabled: true,
      // A trust file that the app core cannot read reaches the page.
      pairedProblem: 'The app cannot read the paired devices: expected value',
    }
    // Another engine than the one of this window: no reload.
    const reload = vi.fn()
    vi.stubGlobal('window', { location: { reload } })
    invoke.mockResolvedValueOnce(list).mockResolvedValueOnce(false)
    expect(await listEngines()).toEqual(list)
    await authorizeEngine('1')
    expect(invoke).toHaveBeenLastCalledWith('authorize_engine', { id: '1' })
    expect(reload).not.toHaveBeenCalled()
    // The engine of this window: the app core reconnected it, and the page
    // loads again on the new connection.
    invoke.mockResolvedValueOnce(true)
    await authorizeEngine('1')
    expect(reload).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it('sends each change of the settings after the answer to the one before', async () => {
    const settings = {
      colorTheme: 'system',
      terminalScreenReader: false,
      terminalProfile: null,
      externalTerminal: null,
    }
    let answer: (value: unknown) => void = () => {}
    invoke
      .mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve)),
      )
      .mockRejectedValueOnce({ code: 'failedPrecondition', message: 'busy' })
      .mockResolvedValueOnce(settings)
    const first = writeSettings({ terminalFontSize: 13 })
    const failed = writeSettings({ terminalFontSize: 14 })
    const last = writeSettings({ terminalFontSize: 15 })
    await new Promise((resolve) => setTimeout(resolve))
    expect(invoke).toHaveBeenCalledTimes(1)
    answer(settings)
    await expect(first).resolves.toEqual(settings)
    // A failed change does not stop the next one.
    await expect(failed).rejects.toThrow('busy')
    await expect(last).resolves.toEqual(settings)
    expect(invoke.mock.calls.map(([, args]) => args)).toEqual([
      { patch: { terminalFontSize: 13 } },
      { patch: { terminalFontSize: 14 } },
      { patch: { terminalFontSize: 15 } },
    ])
  })

  it('sends the request and returns the parsed answer', async () => {
    const repository = {
      name: 'app',
      git: true,
      worktrees: [{ path: '/code/app', branch: 'main', current: true }],
    }
    invoke.mockResolvedValue(repository)
    await expect(openFolder('/code/app')).resolves.toEqual(repository)
    expect(invoke).toHaveBeenCalledWith('request', {
      request: { method: 'folder.open', params: { path: '/code/app' } },
    })
  })

  it('sends a folder identity only for a confirmed pick on the selected engine', async () => {
    const path = '/srv/app'
    const listing = {
      key: path,
      path,
      folders: [],
      truncated: false,
      canOpen: true,
      sharesOnOpen: true,
      folderVersion: 'stamp',
    }
    const folder = { path: '/srv', child: 'app' }
    invoke.mockResolvedValueOnce(listing)
    await expect(browseEngineFolder('other', folder)).resolves.toEqual(listing)
    expect(invoke).toHaveBeenLastCalledWith('browse_engine_folder', {
      engine: 'other',
      folder,
    })
    const picked = { version: 'stamp', approve: true }
    invoke.mockResolvedValueOnce(false)
    await openEngineFolder('other', path, picked)
    expect(invoke).toHaveBeenLastCalledWith('open_engine_folder', {
      engine: 'other',
      path,
      picked,
    })

    const workspace = { key: path, name: 'app', projects: [path], settings: {} }
    invoke.mockResolvedValue(workspace)
    await openWorkspace(path, true, picked.version)
    await openWorkspace(path, false, picked.version)
    await openWorkspace(path)
    expect(invoke.mock.calls.slice(-3)).toEqual([
      [
        'request',
        {
          request: {
            method: 'workspace.open',
            params: { path, approve: true, pickedFolderVersion: 'stamp' },
          },
        },
      ],
      [
        'request',
        {
          request: {
            method: 'workspace.open',
            params: { path, pickedFolderVersion: 'stamp' },
          },
        },
      ],
      ['request', { request: { method: 'workspace.open', params: { path } } }],
    ])
  })

  it('starts with the protocol version, and lists the projects', async () => {
    invoke.mockResolvedValueOnce({
      protocol: PROTOCOL_VERSION,
      root: '/home/me/vvorkflow',
    })
    await expect(hello()).resolves.toEqual({
      protocol: PROTOCOL_VERSION,
      root: '/home/me/vvorkflow',
    })
    expect(invoke).toHaveBeenLastCalledWith('request', {
      request: { method: 'hello', params: { protocol: PROTOCOL_VERSION } },
    })
    const project = { name: 'app', path: '/home/me/vvorkflow/app', git: true }
    invoke.mockResolvedValueOnce([project])
    await expect(listProjects()).resolves.toEqual([project])
    expect(invoke).toHaveBeenLastCalledWith('request', {
      request: { method: 'project.list', params: {} },
    })
  })

  it('throws the code and the message of a refusal', async () => {
    invoke.mockRejectedValue({
      code: 'permissionDenied',
      message: '/etc is not an open folder.',
    })
    const error = await readStatus('/etc').catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(EngineRequestError)
    const { code, message } = error as InstanceType<typeof EngineRequestError>
    expect({ code, message }).toEqual({
      code: 'permissionDenied',
      message: '/etc is not an open folder.',
    })
  })

  it('refuses an answer that does not match the protocol', async () => {
    invoke.mockResolvedValue([{ path: 'a.ts', status: 'renamed' }])
    const error = await readStatus('/code/app').catch(
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(EngineRequestError)
    expect((error as InstanceType<typeof EngineRequestError>).code).toBe(
      'invalidResponse',
    )
  })
})

describe('the stream of the engine', () => {
  it('reads an event, an output frame, and a screen frame', async () => {
    const { readStreamMessage } = await import('../src/shared/api/engine.ts')
    const json = new TextEncoder().encode(
      JSON.stringify({
        event: 'session.ended',
        params: { session: '5f0c2a9e41b7d386', exitCode: 0, signal: null },
      }),
    )
    expect(readStreamMessage(json)).toEqual({
      event: {
        event: 'session.ended',
        params: { session: '5f0c2a9e41b7d386', exitCode: 0, signal: null },
      },
      size: json.byteLength,
    })
    const id = new TextEncoder().encode('5f0c2a9e41b7d386')
    const output = new Uint8Array([0, ...id, 0x6c, 0x73])
    expect(readStreamMessage(output)).toEqual({
      frame: {
        kind: 'output',
        passive: false,
        session: '5f0c2a9e41b7d386',
        bytes: new Uint8Array([0x6c, 0x73]),
      },
      size: 19,
    })
    output[0] = 2
    expect(readStreamMessage(output)).toMatchObject({
      frame: {
        kind: 'output',
        passive: true,
        bytes: new Uint8Array([0x6c, 0x73]),
      },
      size: 19,
    })
    const screen = new Uint8Array([1, ...id, 1, 44, 0, 2, 0x78])
    expect(readStreamMessage(screen)).toMatchObject({
      frame: { kind: 'screen', columns: 300, rows: 2 },
      size: 22,
    })
    expect(readStreamMessage(new Uint8Array([7, 1]))).toBeUndefined()
  })

  it('splits a batch into its messages in their order', async () => {
    const { splitStreamBatch, readStreamMessage } =
      await import('../src/shared/api/engine.ts')
    const id = new TextEncoder().encode('5f0c2a9e41b7d386')
    const output = [0, ...id, 0x6c, 0x73]
    const screen = [1, ...id, 0, 80, 0, 24, 0x78]
    const batch = new Uint8Array([
      ...[0, 0, 0, output.length],
      ...output,
      ...[0, 0, 0, screen.length],
      ...screen,
      // Bytes that are no complete message.
      ...[0, 0, 1],
    ])
    const parts = splitStreamBatch(batch.buffer)
    expect(parts).toEqual([
      new Uint8Array(output),
      new Uint8Array(screen),
      new Uint8Array([0, 0, 1]),
    ])
    expect(readStreamMessage(parts[1])).toMatchObject({
      frame: { kind: 'screen', columns: 80, rows: 24 },
      size: screen.length,
    })
    expect(splitStreamBatch(new ArrayBuffer(0))).toEqual([])
  })

  it('sends input as Base64 of UTF-8, or of bytes for binary input', async () => {
    const { writeSession } = await import('../src/shared/api/engine.ts')
    invoke.mockResolvedValue({})
    await writeSession('5f0c2a9e41b7d386', '가\r')
    await writeSession('5f0c2a9e41b7d386', '\x1b[M\xff!', true)
    expect(
      invoke.mock.calls.map(([, args]) => args.request.params.data),
    ).toEqual([btoa('\xea\xb0\x80\r'), btoa('\x1b[M\xff!')])
  })

  it('tells the bytes that the web UI took in one call', async () => {
    vi.useFakeTimers()
    const { acknowledge } = await import('../src/shared/api/engine.ts')
    invoke.mockResolvedValue(undefined)
    acknowledge(100)
    acknowledge(20)
    expect(invoke).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(invoke).toHaveBeenCalledWith('ack', { bytes: 120 })
    vi.useRealTimers()
  })

  it('reads the pages of a search until the last one, and stops a search that the caller leaves', async () => {
    const found = (path: string) => ({
      version: 'v1',
      path,
      line: 1,
      column: 0,
      preview: 'job',
      start: 0,
      length: 3,
    })
    const options = { matchCase: false, wholeWord: false, regex: false }
    const methods = () =>
      invoke.mock.calls.map(
        ([, value]) =>
          (value as { request: { method: string } }).request.method,
      )
    invoke
      .mockResolvedValueOnce({
        search: 4,
        matches: [found('a.ts')],
        done: false,
        truncated: false,
      })
      .mockResolvedValueOnce({
        search: 4,
        matches: [found('b.ts')],
        done: true,
        truncated: false,
      })
    const pages = []
    for await (const page of searchText('/w', 'job', options)) pages.push(page)
    expect(pages.map((page) => page.matches.map(({ path }) => path))).toEqual([
      ['a.ts'],
      ['b.ts'],
    ])
    expect(methods()).toEqual(['search.text', 'search.more'])
    expect(invoke).toHaveBeenLastCalledWith('request', {
      request: { method: 'search.more', params: { search: 4 } },
    })

    // A caller that leaves after the first page stops the search.
    invoke.mockReset()
    invoke
      .mockResolvedValueOnce({
        search: 5,
        matches: [found('a.ts')],
        done: false,
        truncated: false,
      })
      .mockResolvedValueOnce({})
    for await (const page of searchText('/w', 'job', options)) {
      expect(page.matches).toHaveLength(1)
      break
    }
    expect(methods()).toEqual(['search.text', 'search.cancel'])
    expect(invoke).toHaveBeenLastCalledWith('request', {
      request: { method: 'search.cancel', params: { search: 5 } },
    })

    // An abort stops the search while its next page is on its way, and no
    // page comes after it.
    invoke.mockReset()
    let more: (page: unknown) => void = () => {}
    invoke
      .mockResolvedValueOnce({
        search: 6,
        matches: [found('a.ts')],
        done: false,
        truncated: false,
      })
      .mockReturnValueOnce(new Promise((resolve) => (more = resolve)))
      .mockResolvedValueOnce({})
    const abort = new AbortController()
    const seen: unknown[] = []
    const search = (async () => {
      for await (const page of searchText('/w', 'job', options, abort.signal))
        seen.push(page)
    })()
    await vi.waitFor(() =>
      expect(methods()).toEqual(['search.text', 'search.more']),
    )
    abort.abort()
    expect(methods()).toEqual(['search.text', 'search.more', 'search.cancel'])
    more({ search: 6, matches: [], done: true, truncated: true })
    await search
    expect(seen).toHaveLength(1)
    expect(methods()).toEqual(['search.text', 'search.more', 'search.cancel'])

    // A page that comes after the abort asks for no next page.
    invoke.mockReset()
    invoke
      .mockResolvedValueOnce({
        search: 7,
        matches: [found('a.ts')],
        done: false,
        truncated: false,
      })
      .mockReturnValueOnce(new Promise((resolve) => (more = resolve)))
      .mockResolvedValueOnce({})
    const late = new AbortController()
    const pending = (async () => {
      for await (const page of searchText('/w', 'job', options, late.signal))
        expect(page.search).toBe(7)
    })()
    await vi.waitFor(() =>
      expect(methods()).toEqual(['search.text', 'search.more']),
    )
    late.abort()
    more({ search: 7, matches: [found('b.ts')], done: false, truncated: false })
    await pending
    expect(methods()).toEqual(['search.text', 'search.more', 'search.cancel'])

    // An aborted signal sends no request.
    invoke.mockReset()
    const stopped = new AbortController()
    stopped.abort()
    for await (const page of searchText('/w', 'job', options, stopped.signal))
      expect.unreachable(String(page.search))
    expect(invoke).not.toHaveBeenCalled()
  })
})
