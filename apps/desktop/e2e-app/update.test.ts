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
import { Key, Session, until } from './webdriver.ts'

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

test(
  'the installed app of the release before the latest updates itself to the latest, and its terminal goes on',
  { skip: !installed || !version, timeout: 600_000 },
  async () => {
    const program = installed!
    const folder = dirname(program)
    const engine = join(folder, 'vvorkflow-server.exe')
    const root = mkdtempSync(join(tmpdir(), 'vv-update-'))
    const project = join(root, 'update')
    mkdirSync(project)
    const earlierEngine = hashOf(engine)
    const session = await Session.start(driver, program, [project], {
      ...process.env,
      VVORKFLOW_ROOT: root,
    })
    try {
      const update = await until(
        () =>
          session.findText(
            '[aria-label="Status"] button',
            `Update to ${version}`,
          ),
        `the status bar offers version ${version}`,
        120_000,
      )
      // A terminal session keeps the engine of this version after the update.
      await session.keys([Key.control, Key.shift, 't'])
      await session.wait(
        '.dv-active-group textarea[aria-label="Terminal input"]',
      )
      const earlier = await until(
        async () =>
          engines().find(
            (each) => each.path.toLowerCase() === engine.toLowerCase(),
          ),
        'the engine of the installed app runs',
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
    } finally {
      await session.close().catch(() => undefined)
      powershell(
        `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${folder}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
      )
    }
  },
)
