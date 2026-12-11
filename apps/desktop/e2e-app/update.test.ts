// The update of the installed Windows app of the release before the latest
// to the latest, through the status bar of the app, in the workflow
// `.github/workflows/update-check.yml`. Without `VVORKFLOW_INSTALLED_APP`,
// the test does nothing.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { after, before, test } from 'node:test'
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

/** The SHA-256 hash of a file, or none for a file that is not there. */
const hashOf = (file: string) =>
  powershell(`(Get-FileHash -Algorithm SHA256 '${file}').Hash`)

test(
  'the installed app of the release before the latest updates itself to the latest',
  { skip: !installed || !version, timeout: 600_000 },
  async () => {
    const program = installed!
    // The engine has no version in its file, so its hash tells a new file.
    const engine = program.replace(/[^\\]+$/, 'vvorkflow-server.exe')
    const earlierEngine = hashOf(engine)
    const session = await Session.start(driver, program, [], process.env)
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
      // The app ends while it installs the update, with no reply to the click.
      await update.click().catch(() => undefined)
      await until(
        async () => productVersion(program).startsWith(version!),
        `the installed app has version ${version}`,
        300_000,
      ).catch((thrown: unknown) => {
        throw new Error(
          `${String(thrown)}: ${productVersion(program)}; ${powershell(
            `Get-ChildItem (Split-Path '${program}') | ForEach-Object { $_.Name + ' ' + $_.VersionInfo.ProductVersion }`,
          )}`,
        )
      })
      // The engine of the earlier version can still run, from its file.
      await until(
        async () => hashOf(engine) !== earlierEngine,
        'the installer writes the engine of the latest release',
        60_000,
      ).catch((thrown: unknown) => {
        throw new Error(
          `${String(thrown)}: ${earlierEngine || 'no hash'} before; ${powershell(
            `Get-ChildItem (Split-Path '${program}') | ForEach-Object { '{0} {1} {2} {3}' -f $_.Name, $_.Length, $_.LastWriteTimeUtc.ToString('o'), (Get-FileHash -Algorithm SHA256 $_.FullName).Hash }`,
          )}; ${powershell(
            `Get-CimInstance Win32_Process -Filter "Name like 'vvorkflow%'" | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ExecutablePath, $_.CreationDate }`,
          )}`,
        )
      })
    } finally {
      await session.close().catch(() => undefined)
      powershell(
        `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith((Split-Path '${program}')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
      )
    }
  },
)
