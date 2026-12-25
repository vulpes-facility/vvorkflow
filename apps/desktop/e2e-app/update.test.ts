// The update of the installed Windows app of the release before the latest
// to the latest, through the status bar of the app, in the workflow
// `.github/workflows/update-check.yml`. Without `VVORKFLOW_INSTALLED_APP`,
// the test does nothing.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import {
  activeTitle,
  newTerminalByCommand,
  screen,
  typeInTerminal,
} from './terminal.ts'
import { Session, until } from './webdriver.ts'

/** The program of the installed app of the release before the latest. */
const installed = process.env.VVORKFLOW_INSTALLED_APP
/** The version of the latest release. */
const version = process.env.VVORKFLOW_UPDATE_VERSION
const driver = 'http://127.0.0.1:4444'
let nativeDriver: ChildProcess | undefined

before(async () => {
  if (!installed) return
  nativeDriver = spawn(process.env.VVORKFLOW_NATIVE_DRIVER!, ['--port=4444'], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  await until(
    async () => (await fetch(`${driver}/status`)).ok,
    'the WebDriver of Edge listens',
  )
})

after(() => {
  if (nativeDriver?.pid !== undefined)
    spawnSync('taskkill', ['/T', '/F', '/PID', String(nativeDriver.pid)])
})

const powershell = (command: string) =>
  spawnSync('powershell', ['-NoProfile', '-Command', command], {
    encoding: 'utf8',
  }).stdout.trim()

const productVersion = (program: string) =>
  powershell(`(Get-Item '${program}').VersionInfo.ProductVersion`)

/** The SHA-256 hash of a file. */
const hashOf = (file: string) =>
  createHash('sha256').update(readFileSync(file)).digest('hex')

/** The id and the program of each engine process. */
const engines = () =>
  powershell(
    `Get-CimInstance Win32_Process -Filter "Name like 'vvorkflow-server%'" | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ExecutablePath }`,
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, ...path] = line.split(' ')
      return { id: Number(id), path: path.join(' ') }
    })

/** The files of a folder, with their sizes and hashes, for an error. */
const filesOf = (folder: string) =>
  readdirSync(folder)
    .map((name) => {
      const file = join(folder, name)
      const size = statSync(file).isFile() ? statSync(file).size : 'folder'
      const hash = size === 'folder' ? '' : hashOf(file).slice(0, 12)
      return `${name} ${size} ${hash}`
    })
    .join('; ')

// The engine assigns a new ID to each shell. A different marker after
// restart rules out a match in the restored terminal screen.
async function terminalId(session: Session, phase: 'before' | 'after') {
  await typeInTerminal(
    session,
    `node -p "'${phase}-'+process.env.VVORKFLOW_SESSION"`,
  )
  const output = new RegExp(`${phase}-([0-9a-f]{16})`)
  return until(
    async () => output.exec(await screen(session))?.[1],
    `the shell prints its session ID ${phase} the update`,
  )
}

test(
  'Windows updates from the status bar and runs a new command in the same terminal',
  { skip: !installed || !version, timeout: 600_000 },
  async () => {
    const program = installed!
    const folder = dirname(program)
    const engine = join(folder, 'vvorkflow-server.exe')
    const root = mkdtempSync(join(tmpdir(), 'vv-update-'))
    const project = join(root, 'update')
    mkdirSync(project)
    const earlierEngine = hashOf(engine)
    // The installer relaunches the app outside the test process. Keep both
    // engines on the runner's default profile and open the temporary folder
    // by path. A process-only VVORKFLOW_ROOT would isolate the first engine.
    let session = await Session.start(driver, program, [project])
    try {
      await until(
        () => session.findText('[role="treeitem"]', 'update'),
        'the test workspace opens',
      )
      // A terminal session keeps the engine of this version after the update.
      // The installed release can have another key of New terminal.
      await newTerminalByCommand(session)
      const id = await terminalId(session, 'before')
      const title = await until(
        () => activeTitle(session),
        'the terminal tab has a title',
      )
      const earlier = await until(
        async () =>
          engines().find(
            (each) => each.path.toLowerCase() === engine.toLowerCase(),
          ),
        'the engine of the installed app runs',
      )
      const update = await until(
        () =>
          session.findText(
            '[aria-label="Status"] button',
            `Update to ${version}`,
          ),
        `the status bar offers version ${version}`,
        120_000,
      )
      // The app ends while it installs the update, with no reply to the click.
      await update.click().catch(() => undefined)
      const diagnose = (thrown: unknown) => {
        throw new Error(
          `${String(thrown)}: app ${productVersion(program)}; files ${filesOf(folder)}; engines ${JSON.stringify(engines())}`,
        )
      }
      await until(
        async () => productVersion(program).startsWith(version!),
        `the installed app has version ${version}`,
        300_000,
      ).catch(diagnose)
      await until(
        async () => hashOf(engine) !== earlierEngine,
        'the installer writes the engine of the latest release',
        60_000,
      ).catch(diagnose)
      await until(
        async () => engines().some((each) => each.id !== earlier.id),
        'the updated app starts the engine of its version',
        60_000,
      ).catch(diagnose)
      if (!engines().some((each) => each.id === earlier.id))
        diagnose(new Error('The engine of the earlier version ended'))

      // An old process or a restored screen alone does not prove that the
      // new app can still send input to that shell and read its output.
      await session.close().catch(() => undefined)
      session = await Session.attachWebView(
        driver,
        process.env.VVORKFLOW_WEBVIEW2_PORT!,
      )
      const tab = await until(
        () => session.findText('[role="tab"]', title),
        'the earlier terminal tab comes back',
      ).catch(async (cause: unknown) => {
        const tabs = await session.run<string[]>(
          `return [...document.querySelectorAll('[role="tab"]')].map(tab => tab.textContent).filter(Boolean)`,
        )
        const profiles = readdirSync(
          join(process.env.LOCALAPPDATA!, 'vvorkflow'),
        ).filter(
          (name) => name.startsWith('primary-') && name.endsWith('.lock'),
        )
        throw new Error(
          `Expected tab ${JSON.stringify(title)}, got ${JSON.stringify(tabs)}. Profiles: ${profiles.length}.`,
          { cause },
        )
      })
      await tab.click()
      const restored = await terminalId(session, 'after')
      if (id !== restored)
        throw new Error('The update replaced the terminal session')
    } finally {
      await session.close().catch(() => undefined)
      powershell(
        `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${folder}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
      )
    }
  },
)
