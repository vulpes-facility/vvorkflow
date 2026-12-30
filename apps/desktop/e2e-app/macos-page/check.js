// The page of the macOS check (apps/desktop/e2e-app/macos.test.ts), in the
// place of the web UI: it uses the app core and the engine as the web UI
// does, and tells the test each result.
const { invoke, convertFileSrc } = window.__TAURI_INTERNALS__
const server = 'http://127.0.0.1:47123'

const tell = (name, value) =>
  fetch(`${server}/report?${new URLSearchParams({ name })}`, {
    method: 'POST',
    body: JSON.stringify(value ?? null),
  })

/** Waits until the test lets the page go on after `step`. */
async function go(step) {
  for (;;) {
    const answer = await fetch(`${server}/go?${new URLSearchParams({ step })}`)
    if (answer.ok) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

const request = (method, params) =>
  invoke('request', { request: { method, params } })

/**
 * The refusal of a command of the app core, which is an engine error with
 * its code and its message, or `allowed` when the command succeeds.
 */
const refusal = (command, args) =>
  invoke(command, args).then(
    () => 'allowed',
    (error) => `${error?.code}: ${error?.message}`,
  )

/** A path outside the open folder and a file cannot start another app. */
async function checkExternalTerminal(worktree) {
  for (const [entry, expected] of [
    [{ worktree: worktree + '/..', path: '' }, 'permissionDenied'],
    [{ worktree, path: '..' }, 'invalidArgument'],
    [{ worktree, path: 'clip.webm' }, 'invalidArgument'],
  ]) {
    const code = await invoke('open_external_terminal', {
      folder: { entry },
    }).then(
      () => 'opened',
      (error) => error?.code,
    )
    if (code !== expected)
      throw new Error(
        `open_external_terminal returned ${code}, expected ${expected}`,
      )
  }
}

/** Plays a video of a worktree from the scheme `vvfile`, and seeks in it. */
async function video(worktree, path, play) {
  const { revision } = await request('file.readRange', {
    worktree,
    path,
    offset: 0,
    length: 0,
  })
  const element = document.createElement('video')
  element.muted = true
  element.preload = 'auto'
  document.body.append(element)
  const events = []
  for (const name of [
    'loadstart',
    'loadedmetadata',
    'loadeddata',
    'canplay',
    'progress',
    'suspend',
    'stalled',
    'waiting',
    'seeking',
    'seeked',
    'playing',
    'error',
  ])
    element.addEventListener(name, () => events.push(name))
  const ranges = (list) =>
    Array.from({ length: list.length }, (_, i) => [list.start(i), list.end(i)])

  // Keep the waits together inside the deadline of the page report.
  let waitingFor = 'loadedmetadata'
  let timer
  const failed = new Promise((_, reject) => {
    element.addEventListener('error', () =>
      reject(
        new Error(`error ${element.error?.code}: ${element.error?.message}`),
      ),
    )
    timer = setTimeout(() => {
      const state = {
        readyState: element.readyState,
        networkState: element.networkState,
        seeking: element.seeking,
        currentTime: element.currentTime,
        buffered: ranges(element.buffered),
        seekable: ranges(element.seekable),
        events,
      }
      reject(
        new Error(
          `Waiting for ${waitingFor} after 30 s: ${JSON.stringify(state)}`,
        ),
      )
    }, 30_000)
  })
  const next = (name) =>
    Promise.race([
      failed,
      new Promise((resolve) =>
        element.addEventListener(name, resolve, { once: true }),
      ),
    ])
  try {
    const metadata = next('loadedmetadata')
    element.src = `${convertFileSrc('', 'vvfile')}?${new URLSearchParams({ worktree, path, revision })}`
    await metadata
    const duration = element.duration
    const target = duration * 0.5
    // Metadata can arrive before the first frame. A seek with no seekable
    // range can end without a seeked event. Wait before the only seek.
    waitingFor = 'a seekable midpoint'
    while (
      element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !ranges(element.seekable).some(
        ([start, end]) => start <= target && target <= end,
      )
    ) {
      await Promise.race([
        failed,
        new Promise((resolve) => setTimeout(resolve, 25)),
      ])
    }
    waitingFor = 'seeked'
    const sought = next('seeked')
    element.currentTime = target
    await sought
    const seeked = element.currentTime
    let played = 0
    if (play) {
      waitingFor = 'playback'
      await Promise.race([failed, element.play()])
      const start = element.currentTime
      await new Promise((resolve) => setTimeout(resolve, 2000))
      played = element.currentTime - start
      element.pause()
    }
    return { duration, seeked, played }
  } catch (thrown) {
    return { error: String(thrown?.message ?? thrown) }
  } finally {
    clearTimeout(timer)
    element.remove()
  }
}

/** Opens a page of the browser panel, and hides and shows it. */
async function page() {
  const bounds = { x: 240, y: 160, width: 480, height: 300 }
  await invoke('browser_open', {
    id: 'check',
    address: `${server}/page`,
    bounds,
  })
  await tell('page opened', bounds)
  await go('opened')
  await invoke('browser_place', { id: 'check', bounds, visible: false })
  await tell('page hidden', bounds)
  await go('hidden')
  await invoke('browser_place', { id: 'check', bounds, visible: true })
  await tell('page shown', bounds)
  await go('shown')
  await invoke('browser_close', { id: 'check' })
}

// Exercise the app permissions without opening a listener or trusting a peer.
async function checkAccess() {
  await invoke('local_access', { action: { action: 'read' } })
  const inventory = await invoke('agent_home')
  if (!Array.isArray(inventory.files) || inventory.plugins.length !== 3)
    throw new Error('Missing local agent inventory')
  const denied = await refusal('read_agent_instruction', {
    label: '~/private.txt',
  })
  if (
    !denied.startsWith('notFound: ') ||
    !denied.includes('instruction file is unavailable')
  )
    throw new Error(`Unexpected instruction access result: ${denied}`)
  await invoke('device_certificate')
  const id = 'check-access'
  const channel = window.__TAURI_INTERNALS__.transformCallback(() => {}, true)
  const refused = await refusal('pair_device', {
    id,
    target: { name: '', address: '' },
    channel: `__CHANNEL__:${channel}`,
  })
  if (
    refused !==
    'failedPrecondition: Turn on remote connections on this device first.'
  )
    throw new Error(`pair_device: ${refused}`)
  const expired = await refusal('pairing_decision', { id, permissions: null })
  if (expired !== 'failedPrecondition: This pairing is no longer active.')
    throw new Error(`pairing_decision: ${expired}`)
}

// No file of the test came from a drop, even one in this open worktree.
async function checkDrop(worktree) {
  const paths = [worktree + '/clip.webm']
  for (const [command, args] of [
    ['inspect_dropped_paths', { paths, forCopy: true }],
    [
      'import_dropped_entries',
      { sources: paths, destination: { worktree, path: '' } },
    ],
  ]) {
    const code = await invoke(command, args).then(
      () => 'allowed',
      (error) => error.code,
    )
    if (code !== 'permissionDenied')
      throw new Error(`${command} without a drop: ${code}`)
  }
}

// Each window installs its own IPC stream before writing to its shell.
// The first window must still receive output after the second attaches.
async function windows(first) {
  const label = first ? 'first' : 'second'
  const [{ path: project }] = await request('project.list', {})
  const path = project + '/active.vvorkflow-workspace'
  const { key } = first
    ? await request('workspace.write', {
        path,
        projects: [project],
        settings: {},
      })
    : await request('workspace.open', { path })
  if (!first && (await invoke('claim_workspace', { key, continues: [] })))
    throw new Error('Duplicate workspace accepted')
  if (
    !(await invoke('claim_workspace', {
      key: first ? key : project,
      continues: [],
    }))
  )
    throw new Error('Workspace claim failed')
  if (first) {
    await request('workspace.saveState', { key, state: { draft: 'keep' } })
  } else {
    for (const [method, params] of [
      ['workspace.write', { path, projects: [], settings: {} }],
      ['workspace.saveState', { key, state: { draft: 'replace' } }],
    ]) {
      const error = await request(method, params).catch((reason) => reason)
      if (!error?.message?.includes('open in another window'))
        throw new Error('Missing window ownership check for ' + method)
    }
  }
  let text = ''
  const resumed = Promise.withResolvers()
  const ended = Promise.withResolvers()
  const output = new Promise((resolve, reject) => {
    const read = (bytes) => {
      void invoke('ack', { bytes: bytes.byteLength })
      if (
        bytes[0] === 123 &&
        JSON.parse(new TextDecoder().decode(bytes)).event === 'session.ended'
      )
        ended.resolve()
      if (bytes[0] !== 0) return
      text += new TextDecoder().decode(bytes.slice(17))
      if (text.includes(first ? 'second-ok' : 'first-ok'))
        reject(new Error('Crossed terminal streams'))
      if (text.includes(label + '-ok')) resolve()
      if (text.includes('still-here')) resumed.resolve()
    }
    // Each channel message is a batch: each message after its length as 4
    // bytes in big-endian order.
    const callback = window.__TAURI_INTERNALS__.transformCallback(
      ({ message }) => {
        if (!message) return
        const view = new DataView(message)
        for (let at = 0; at + 4 <= message.byteLength;) {
          const length = view.getUint32(at)
          read(new Uint8Array(message, at + 4, length))
          at += 4 + length
        }
      },
    )
    void invoke('stream', { channel: '__CHANNEL__:' + callback })
      .then(() => tell(label + '-stream', true))
      .catch(reject)
  })
  await go(label + '-stream')
  const { id: session } = await request('session.create', {
    columns: 80,
    rows: 24,
    workspace: label,
  })
  await request('session.attach', { session })
  // The same window target as onWindowEvent. Register before the other
  // window can save, then read the value that the app core has saved.
  if (first) {
    const changed = Promise.withResolvers()
    await invoke('plugin:event|listen', {
      event: 'settings-changed',
      target: {
        kind: 'Window',
        label: window.__TAURI_INTERNALS__.metadata.currentWindow.label,
      },
      handler: window.__TAURI_INTERNALS__.transformCallback(
        changed.resolve,
        true,
      ),
    })
    await invoke('new_window')
    await changed.promise
    const saved = await invoke('read_settings')
    await tell('other-grouping', saved.pagerAgentGrouping)
  } else {
    await invoke('write_settings', {
      patch: { pagerAgentGrouping: 'machine' },
    })
  }
  await tell(label + '-attached', true)
  await go('second-attached')
  await request('session.write', {
    session,
    data: btoa("printf '%s%s\\n' " + label + ' -ok\r'),
  })
  await output
  await tell(label + '-received', true)
  if (!first) {
    await request('session.kill', { session })
    await ended.promise
    await invoke('plugin:window|destroy')
    return
  }
  await go('second-received')
  while ((await invoke('plugin:window|get_all_windows')).length > 1)
    await new Promise((resolve) => setTimeout(resolve, 50))
  const original = await request('workspace.open', { path })
  if (original.projects[0] !== project || original.state?.draft !== 'keep')
    throw new Error('Another window changed the workspace or its draft')
  if (!(await invoke('claim_workspace', { key: project, continues: [] })))
    throw new Error('The closed window kept its workspace')
  await request('session.write', {
    session,
    data: btoa("printf '%s%s\\n' still -here\r"),
  })
  await resumed.promise
  await request('session.kill', { session })
  await ended.promise
  await tell('windows-done', true)
  await go('close-last')
  await invoke('plugin:window|destroy')
}

async function main() {
  try {
    const folders = await invoke('startup_folders')
    if (folders?.[0]?.endsWith('/tray-return')) {
      await tell('tray-returned', true)
      await go('stop-engine')
      await request('shutdown', { force: false })
      await tell('tray-stopped', true)
      return
    }
    if (folders === null || folders[0]?.endsWith('/windows-check')) {
      await windows(folders !== null)
      return
    }
    await tell('window', {
      screenX,
      screenY,
      innerWidth,
      innerHeight,
      outerWidth,
      outerHeight,
      devicePixelRatio,
    })
    await import('/probe/probe.js')
    await tell('probe', await globalThis.vvProbe(server))
    const [folder] = folders
    // Settings can be the first view to need the local engine.
    await checkAccess()
    const { worktrees } = await request('folder.open', { path: folder })
    const worktree = worktrees[0].path
    await checkDrop(worktree)
    const { revision } = await request('file.readRange', {
      worktree,
      path: 'photo.jpg',
      offset: 0,
      length: 0,
    })
    const photo = new Image()
    photo.src = `${convertFileSrc('', 'vvfile')}?${new URLSearchParams({ worktree, path: 'photo.jpg', revision })}`
    document.body.append(photo)
    await tell(
      'photo',
      await photo.decode().then(
        () => `${photo.naturalWidth}x${photo.naturalHeight}`,
        (error) => String(error),
      ),
    )
    photo.remove()
    await tell('clip.webm', await video(worktree, 'clip.webm', false))
    await tell('long.webm', await video(worktree, 'long.webm', true))
    await checkExternalTerminal(worktree)
    await page()
  } catch (thrown) {
    await tell('error', String(thrown?.message ?? JSON.stringify(thrown)))
  }
  await tell('done')
}

main()
