import type { Channel } from '@tauri-apps/api/core'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import type { LinkPaths } from '../src/shared/api'
import { sampleLocate, treeOf } from './locate'
import { typeScriptFile, typeScriptOriginal } from './editor'
import type { TerminalSession } from '../src/shared/api'
import { terminals } from './terminals'
import { androidNoticesText } from './third-party-notices'

const markdownFile = [
  '# Atlas API',
  '[Queue settings](#queue-settings) · [Job queue](src/job-queue.ts)',
  '',
  '[Documentation](https://Docs.Example.org:8443/api?q=jobs#queue)',
  '',
  '![Queue diagram](docs/queue.png) ![Build](https://images.example.org/build.png)',
  '| State | Attempts | Next retry | Last response | Result |',
  '| --- | --- | --- | --- | --- |',
  '| Running | 4 | 2026-12-24T11:30:00Z | Accepted | Pending |',
  '',
  '```sh',
  'curl --fail --silent --show-error https://api.example.org/queues/slow/jobs',
  '```',
  '',
  ...Array.from({ length: 12 }, (_, i) => 'Worker ' + (i + 1) + '\n'),
  '## Queue settings',
  '',
  'Limit concurrent jobs per worker.',
].join('\n')

const path = '/home/alex/projects/atlas-api'
/**
 * A shell on the PC, whose program then sets the title of the terminal
 * (OSC 0) and asks for focus reports (DECSET 1004), as a full-screen
 * program can.
 */
export const phoneSession: TerminalSession = {
  ...terminals[1],
  subscribe(sink) {
    const stop = terminals[1].subscribe(sink)
    sink.output('\x1b]0;pnpm test\x07\x1b[?1004h', () => {})
    // A web address in the output, which a tap opens after the app asks.
    sink.output(
      'Coverage report: https://ci.example.org/atlas-api/coverage\r\n',
      () => {},
    )
    return stop
  },
}
/**
 * A shell of a PC on Windows in ConPTY, which asks for win32 input records
 * (DECSET 9001). The soft keyboard of a phone sends text and composition
 * events, so the Android terminal takes no such mode.
 */
export const phoneWindowsSession: TerminalSession = {
  ...phoneSession,
  folder: 'C:\\Users\\alex\\atlas-api',
  subscribe(sink) {
    const stop = phoneSession.subscribe(sink)
    sink.output('\x1b[?9001h', () => {})
    return stop
  },
}
export const phoneTerminal = {
  ...phoneSession,
  columns: 48,
  rows: 32,
  folder: path,
  workspace: path,
}

declare global {
  interface Window {
    /** The link to the sample PC, which a test cuts and restores. */
    phoneLink?: {
      /** Ends the connection, as the app core does: `connection.closed`. */
      close: () => void
      /** The number of the next probes that cannot reach the PC. */
      unreachable: number
      /** Whether the PC refuses each probe, as for a revoked trust. */
      refused: boolean
      /** Writes a new text of `src/job-queue.ts` on the PC, as another program does. */
      edit: (text: string) => void
      /** Sets the projects of the workspace, as another client does. */
      projects: (paths: string[]) => void
      /** The destinations confirmed in the external link sheet. */
      openedLinks: string[]
      copies: string[]
      copyCancelled: boolean
      /** The worktree of each terminal that the app started. */
      started: string[]
      resizes: { columns: number; rows: number }[]
      inputs: string[]
      attachments: number
      failWatch: boolean
      legacy: boolean
      /** The local backup of the workspace, which the app core restores. */
      state?: unknown
      /** The text of each save of the app. */
      written: string[]
      /** The query of each `search.files`. */
      searches: string[]
      /** Each `worktree.watch` and `worktree.unwatch`, with its worktree. */
      watches: string[]
      /** Whether `search.files` waits for `answer`. */
      hold: boolean
      /** Answers each `search.files` that waits. */
      answer: () => void
      /** The query of each `search.text`. */
      textSearches: string[]
      /** Whether `search.more` waits for `more`, or for `search.cancel`. */
      holdMore: boolean
      /** Answers each `search.more` that waits. */
      more: () => void
      /** The search of each `search.cancel`. */
      cancels: number[]
      /** The worktrees whose `git.status` waits for `reply`. */
      statusHeld: string[]
      /** Stops holding the `git.status` of `worktree`, and answers each that waits. */
      reply: (worktree: string) => void
      /** Presses the Back button of Android. */
      back: () => void
      backListeners: () => number
      /** Requests made over the PC link, including connection changes. */
      requests: string[]
      checks: number
      failCheck: boolean
      /** Gives the answer of `check_release`, which waits for it. */
      publish: (answer: string | null) => void
      /** The tag of each release page that the app opened, or null for the list. */
      opened: (string | null)[]
      /** The refusal of each connection to a PC, such as of another protocol. */
      refusal?: string
    }
  }
}

// A guide in Korean, for a search of whole Korean syllables.
const koreanGuide = [
  '# 작업 큐 안내',
  '',
  '실패한 작업은 RETRY_DELAY_MS만큼 기다린 뒤 다시 실행합니다.',
  '',
].join('\n')

/** The matches of `query` in a text, as the engine gives them, by line. */
function matchesIn(
  path: string,
  text: string,
  version: string,
  query: string,
  { matchCase, wholeWord, regex }: Record<string, boolean>,
) {
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (wholeWord) source = `\\b(?:${source})\\b`
  let pattern: RegExp
  try {
    pattern = new RegExp(source, matchCase ? 'gu' : 'giu')
  } catch {
    throw {
      code: 'invalidArgument',
      message: 'The query is not a valid expression: ' + query,
    }
  }
  return text.split('\n').flatMap((line, index) =>
    [...line.matchAll(pattern)].map((match) => ({
      version,
      path,
      line: index + 1,
      column: match.index,
      preview: line,
      start: match.index,
      length: match[0].length,
    })),
  )
}

// The git status of each worktree of the sample PC, for the marks of the
// files and the changes.
const changedPaths = [
  { path: 'src/job-queue.ts', status: 'modified' },
  { path: 'src/worker.ts', status: 'added' },
  { path: 'docs/old-guide.md', status: 'deleted' },
  { path: 'data/events.ndjson', status: 'modified' },
  { path: 'data/ticks.ndjson', status: 'modified' },
  { path: 'notes/', status: 'untracked' },
  { path: 'dist/', status: 'ignored' },
]
const oldGuide = '# Old guide\n\nThis page moved to the README.\n'
const workerText = 'export const worker = () => {}\n'
// A text larger than the diffs that the phone shows.
const events = '{"event":"tick"}\n'.repeat(12_000)
// 9,900 long lines that repeat, of which the file removed 2,500: more
// removed lines than the phone draws.
const tick =
  '{"event":"tick","queue":"default","retries":3,"delay":250,"source":"scheduler-main"}'
const ticks = (changed: boolean) =>
  (tick + '\n').repeat(changed ? 7_400 : 9_900)
const missing = (path: string) => ({
  code: 'notFound',
  message: path + ' does not exist.',
})

// The files of each worktree of the sample PC, for Quick Open.
const sampleFiles = [
  'README.md',
  'package.json',
  'src/job-queue.ts',
  'src/worker.ts',
  'tests/job-queue.test.ts',
  'docs/한국어-안내.md',
]

/** The places of the links of a document, in each worktree of the sample PC. */
const locate = sampleLocate(() => treeOf(sampleFiles))

/**
 * The roots of a PC on Windows, in the verbatim form that its engine gives
 * (docs/conventions/engine.md): a drive and a UNC share.
 */
const windowsProjects = '\\\\?\\C:\\Users\\alex\\projects'
const windowsShare = '\\\\?\\UNC\\nas\\projects\\client-android'

/**
 * The sample PC and its app core. `release` is the answer of `check_release`;
 * without it, the check waits for `phoneLink.publish`. On a PC on Windows,
 * the engine gives each path in its verbatim form.
 */
export function phoneIPC(
  saved: boolean,
  readOnly: boolean,
  release?: string | null,
  windows = false,
) {
  const projectsRoot = windows ? windowsProjects : '/home/alex/projects'
  const separator = windows ? '\\' : '/'
  const projectPath = (name: string) =>
    windows && name === 'client-android'
      ? windowsShare
      : projectsRoot + separator + name
  const path = projectPath('atlas-api')
  const terminal = { ...phoneTerminal, folder: path, workspace: path }
  let text = typeScriptFile.text
  let readme = markdownFile
  let version = 1
  let stream: Channel<ArrayBuffer> | undefined
  const send = (event: string, params: unknown) =>
    stream?.onmessage(
      new TextEncoder().encode(JSON.stringify({ event, params })).buffer,
    )
  const waiting: (() => void)[] = []
  // The search of the connection: its pages after the first, one file each.
  let search = { id: 0, pages: [] as unknown[][] }
  const moreWaiting: ((stopped: boolean) => void)[] = []
  const statusWaiting: { worktree: string; answer: () => void }[] = []
  // The handlers of the Back button of Android, by channel.
  const backs = new Map<number, Channel<unknown>>()
  let published: (answer: string | null) => void = () => {}
  const check =
    release === undefined
      ? new Promise<string | null>((resolve) => (published = resolve))
      : Promise.resolve(release)
  const link = {
    close: () => send('connection.closed', {}),
    unreachable: 0,
    refused: false,
    edit: (next: string) => {
      text = next
      version += 1
      send('worktree.changed', { worktree: path, paths: ['src/job-queue.ts'] })
    },
    projects: (paths: string[]) => {
      projects = paths
      send('workspace.changed', {})
    },
    openedLinks: [] as string[],
    copies: [] as string[],
    copyCancelled: false,
    started: [] as string[],
    resizes: [] as { columns: number; rows: number }[],
    inputs: [] as string[],
    attachments: 0,
    failWatch: false,
    legacy: false,
    state: undefined as unknown,
    written: [] as string[],
    searches: [] as string[],
    watches: [] as string[],
    hold: false,
    answer: () => {
      for (const answer of waiting.splice(0)) answer()
    },
    textSearches: [] as string[],
    holdMore: false,
    more: () => {
      for (const answer of moreWaiting.splice(0)) answer(false)
    },
    cancels: [] as number[],
    statusHeld: [] as string[],
    reply: (worktree: string) => {
      link.statusHeld = link.statusHeld.filter((held) => held !== worktree)
      for (const call of statusWaiting.filter((c) => c.worktree === worktree)) {
        statusWaiting.splice(statusWaiting.indexOf(call), 1)
        call.answer()
      }
    },
    back: () => {
      for (const handler of backs.values())
        handler.onmessage({ canGoBack: false })
    },
    backListeners: () => backs.size,
    requests: [] as string[],
    checks: 0,
    failCheck: false,
    publish: (answer: string | null) => published(answer),
    opened: [] as (string | null)[],
    refusal: undefined as string | undefined,
  }
  let projects = [path]
  window.phoneLink = link
  const repository = (folder: string) => ({
    git: true,
    name: folder.split(/[/\\]/).at(-1),
    worktrees: [{ path: folder, branch: 'develop', current: true }],
  })
  const workspace = () => ({
    key: path,
    name: 'atlas-api',
    projects,
    settings: {},
    file: link.legacy ? path + '.vvorkflow-workspace' : null,
    state: link.state,
  })
  const welcome = {
    protocol: 22,
    root: projectsRoot,
    permissions: readOnly
      ? ['files.read']
      : ['files.read', 'files.write', 'terminal'],
  }
  let pcs = saved
    ? [
        { id: 'studio', name: 'Studio Mac', address: '100.64.0.2:7879' },
        { id: 'desktop', name: 'Windows desktop', address: '100.64.0.3:7879' },
      ]
    : []
  // Studio Mac has unsaved drafts in the local backups.
  const drafts: Record<string, number> = { studio: 3 }
  let holding: { attempt: string; finish: () => void } | undefined
  mockIPC((command, args) => {
    if (command.startsWith('pc_')) link.requests.push(command)
    if (command === 'pc_cancel_copy') {
      if (
        holding &&
        holding.attempt === (args as { attempt: string }).attempt
      ) {
        link.copyCancelled = true
        holding.finish()
        holding = undefined
      }
      return
    }
    if (command === 'pc_check_copy' || command === 'pc_open_copy') {
      const { target } = args as { target: { path: string } }
      // The refusal of the app core, as the classifier of the copies gives it.
      if (target.path === 'src/worker.ts')
        throw {
          code: 'failedPrecondition',
          message: 'Programs from another computer do not open here.',
        }
      if (command === 'pc_open_copy' && target.path === 'LICENSE') {
        const { attempt } = args as { attempt: string }
        return new Promise<void>((finish) => {
          holding = { attempt, finish }
        })
      }
      if (command === 'pc_open_copy') link.copies.push(target.path)
      return
    }
    if (command === 'open_link') {
      link.openedLinks.push((args as { url: string }).url)
      return null
    }
    if (command === 'pc_list') return pcs
    if (command === 'pc_drafts') return drafts[(args as { id: string }).id] ?? 0
    if (command === 'pc_forget') {
      const { id } = args as { id: string }
      delete drafts[id]
      pcs = pcs.filter((pc) => pc.id !== id)
      return null
    }
    if (command === 'pc_connect') {
      if (link.refusal) throw link.refusal
      return welcome
    }
    if (command === 'check_release') {
      link.checks++
      if (link.failCheck) throw new Error('Offline')
      return check
    }
    if (command === 'plugin:app|version') return '0.19.0'
    if (command === 'third_party_notices') return androidNoticesText
    if (command === 'open_release_page') {
      link.opened.push((args as { tag?: string }).tag ?? null)
      return null
    }
    // The app core opens the connection again, which ends the earlier one.
    if (command === 'pc_resume') {
      link.close()
      return welcome
    }
    if (command === 'stream') {
      stream = (args as { channel: Channel<ArrayBuffer> }).channel
      return null
    }
    if (command === 'pc_pair')
      throw new Error('Pair with a PC in the Android app.')
    if (command === 'plugin:app|register_listener') {
      const { event, handler } = args as {
        event: string
        handler: Channel<unknown>
      }
      if (event === 'back-button') backs.set(handler.id, handler)
      return null
    }
    if (command === 'plugin:app|remove_listener') {
      backs.delete((args as { channelId: number }).channelId)
      return null
    }
    if (command !== 'request') return
    const { request } = args as {
      request: {
        method: string
        params: { text?: string; path?: string; worktree?: string }
      }
    }
    link.requests.push(request.method)
    switch (request.method) {
      case 'hello':
        if (link.unreachable > 0) {
          link.unreachable -= 1
          // The code of the app core for a PC that it cannot reach.
          throw { code: 'unavailable', message: 'The PC is offline.' }
        }
        if (link.refused)
          throw { code: 'permissionDenied', message: 'Trust was revoked.' }
        return welcome
      case 'workspace.recent':
        return [{ key: path, name: 'atlas-api', file: null }]
      case 'project.list':
        return ['atlas-api', 'atlas-web', 'client-android'].map((name) => ({
          path: projectPath(name),
          name,
          git: true,
        }))
      case 'workspace.saveState':
        link.state = (request.params as { state: unknown }).state
        return {}
      case 'workspace.resume':
        return {
          opened: {
            workspace: workspace(),
            projects: {
              entries: projects.map((project) => ({
                value: repository(project),
              })),
            },
          },
          sessions: readOnly
            ? {
                error: {
                  code: 'permissionDenied',
                  message: 'No terminal access.',
                },
              }
            : { value: [terminal] },
        }
      case 'workspace.open':
        if (link.failWatch && (request.params as { watch?: boolean }).watch)
          throw {
            code: 'failedPrecondition',
            message: 'Cannot read the workspace.',
          }
        return workspace()
      case 'folder.open':
        return repository(request.params.path ?? path)
      case 'directory.list':
        return request.params.path
          ? [
              { kind: 'file', name: 'job-queue.ts' },
              { kind: 'file', name: 'worker.ts' },
            ]
          : [
              ...['docs', 'src', 'tests'].map((name) => ({
                kind: 'folder',
                name,
              })),
              ...[
                '.editorconfig',
                '.gitignore',
                'LICENSE',
                'package.json',
                'README.md',
                'tsconfig.json',
              ].map((name) => ({ kind: 'file', name })),
            ]
      case 'entry.locate':
        return locate(request.params as unknown as LinkPaths).then(
          (located) => ({ located }),
        )
      case 'file.read': {
        const file = request.params.path
        if (file === 'docs/한국어-안내.md')
          return { text: koreanGuide, version: '1' }
        if (file === 'docs/old-guide.md') throw missing(file)
        if (file === 'src/worker.ts') return { text: workerText, version: '1' }
        if (file === 'data/events.ndjson')
          return { text: events + '{"event":"stop"}\n', version: '1' }
        if (file === 'data/ticks.ndjson')
          return { text: ticks(true), version: '1' }
        return {
          text: file === 'README.md' ? readme : text,
          version: String(version),
        }
      }
      case 'git.status': {
        const worktree = request.params.worktree ?? ''
        if (!link.statusHeld.includes(worktree)) return changedPaths
        return new Promise((resolve) =>
          statusWaiting.push({ worktree, answer: () => resolve(changedPaths) }),
        )
      }
      case 'git.show': {
        // The text in HEAD, as the desktop diff of the sample shows it.
        const file = request.params.path
        if (file === 'src/worker.ts') throw missing(file)
        if (file === 'docs/old-guide.md')
          return { text: oldGuide, version: 'h' }
        if (file === 'data/events.ndjson') return { text: events, version: 'h' }
        if (file === 'data/ticks.ndjson')
          return { text: ticks(false), version: 'h' }
        return { text: typeScriptOriginal, version: 'h' }
      }
      case 'file.write':
        if (request.params.path === 'README.md')
          readme = request.params.text ?? readme
        else text = request.params.text ?? text
        link.written.push(request.params.text ?? '')
        return { version: String(++version) }
      case 'search.files': {
        const { worktrees = [], query = '' } = request.params as {
          worktrees?: string[]
          query?: string
        }
        link.searches.push(query)
        const text = query.trim().toLowerCase()
        const files = worktrees.flatMap((worktree) =>
          sampleFiles
            .filter((file) => file.toLowerCase().includes(text))
            .map((file) => ({ worktree, path: file, score: 2 })),
        )
        if (!link.hold) return { files }
        return new Promise((resolve) => waiting.push(() => resolve({ files })))
      }
      case 'search.text': {
        const { query = '', ...options } = request.params as {
          query?: string
        } & Record<string, boolean>
        link.textSearches.push(query)
        const files: [string, string, string][] = [
          ['README.md', readme, String(version)],
          ['docs/한국어-안내.md', koreanGuide, '1'],
          ['src/job-queue.ts', text, String(version)],
        ]
        const pages = files
          .map(([file, content, at]) =>
            matchesIn(file, content, at, query, options),
          )
          .filter((matches) => matches.length > 0)
        // A new search stops the one before it, whose page that waits ends.
        for (const answer of moreWaiting.splice(0)) answer(true)
        search = { id: search.id + 1, pages: pages.slice(1) }
        return {
          search: search.id,
          matches: pages[0] ?? [],
          done: pages.length <= 1,
          truncated: false,
        }
      }
      case 'search.more': {
        const { search: id } = request.params as { search: number }
        if (id !== search.id)
          throw { code: 'notFound', message: 'The search ended.' }
        const page = (stopped: boolean) => {
          const matches = stopped ? [] : (search.pages.shift() ?? [])
          return {
            search: id,
            matches,
            done: stopped || search.pages.length === 0,
            truncated: stopped,
          }
        }
        if (!link.holdMore) return page(false)
        return new Promise((resolve) =>
          moreWaiting.push((stopped) => resolve(page(stopped))),
        )
      }
      case 'search.cancel': {
        const { search: id } = request.params as { search: number }
        link.cancels.push(id)
        if (id === search.id)
          for (const answer of moreWaiting.splice(0)) answer(true)
        return {}
      }
      case 'worktree.watch':
      case 'worktree.unwatch':
        link.watches.push(request.method + ' ' + request.params.worktree)
        return {}
      case 'session.attach': {
        // The PC restores its current grid in a screen frame on each attach.
        const { session } = request.params as { session: string }
        const size = link.resizes.at(-1) ?? terminal
        const frame = new Uint8Array(21)
        frame[0] = 1
        frame.set(new TextEncoder().encode(session), 1)
        const view = new DataView(frame.buffer)
        view.setUint16(17, size.columns)
        view.setUint16(19, size.rows)
        stream?.onmessage(frame.buffer)
        link.attachments += 1
        return {
          ...terminal,
          id: session,
          columns: size.columns,
          rows: size.rows,
        }
      }
      case 'session.resize': {
        const { columns, rows } = request.params as {
          columns: number
          rows: number
        }
        link.resizes.push({ columns, rows })
        send('session.resized', request.params)
        return {}
      }
      case 'session.write':
        link.inputs.push(atob((request.params as { data: string }).data))
        return {}
      case 'session.list':
        return [terminal]
      case 'session.create':
        link.started.push(request.params.worktree ?? '')
        return { ...terminal, id: '0000000000000003' }
      default:
        return {}
    }
  })
  return clearMocks
}
