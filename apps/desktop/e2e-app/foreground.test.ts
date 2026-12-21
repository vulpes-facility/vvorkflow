// A later start of the app on Windows hands its folders to the running app,
// which takes the foreground only as Windows allows, and never presses a key
// to take it (docs/architecture/workbench.md, "Workspace windows"). A pressed
// Alt key can end a composition of the IME in the window of another program.
// It runs on Windows with `VVORKFLOW_APP`, and it does nothing when the user
// gave input in the last 5 minutes, because it takes the foreground.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const app = process.env.VVORKFLOW_APP
const probe = join(
  dirname(fileURLToPath(import.meta.url)),
  'foreground-probe.ps1',
)

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test(
  'a handed start takes the foreground only as Windows allows, and presses no key',
  { skip: !app || process.platform !== 'win32', timeout: 180_000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'vv-foreground-'))
    // The folders of this test in place of the folders of the user.
    const home = join(base, 'home')
    // Without the variables of a vvorkflow terminal that runs this test.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^VVORKFLOW/i.test(key)),
    )
    const env = {
      ...inherited,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      TEMP: join(base, 'tmp'),
      TMP: join(base, 'tmp'),
      VVORKFLOW_ROOT: join(base, 'projects'),
    }
    const folder = (name: string) => {
      const path = join(env.VVORKFLOW_ROOT, name)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'notes.md'), `# ${name}\n`)
      return path
    }
    for (const path of [env.APPDATA, env.LOCALAPPDATA, env.TEMP])
      mkdirSync(path, { recursive: true })
    const first = spawn(app!, [folder('first')], { env, stdio: 'ignore' })
    try {
      // The app listens for later starts before it opens its window.
      for (let tries = 0; ; tries++) {
        const window = spawnSync(
          'pwsh',
          [
            '-NoProfile',
            '-Command',
            `(Get-Process -Id ${first.pid}).MainWindowHandle`,
          ],
          { encoding: 'utf8' },
        ).stdout.trim()
        if (window && window !== '0') break
        assert.ok(tries < 120, 'the app opens its window')
        await pause(500)
      }
      const ready = join(base, 'ready')
      const done = join(base, 'done')
      const watch = spawn(
        'pwsh',
        [
          '-NoProfile',
          '-STA',
          '-File',
          probe,
          '-Exe',
          app!,
          '-Folder',
          folder('second'),
          '-Ready',
          ready,
          '-Done',
          done,
          '-App',
          String(first.pid),
        ],
        { env, stdio: ['ignore', 'pipe', 'inherit'] },
      )
      let output = ''
      watch.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
      const exited = new Promise((resolve) => watch.on('exit', resolve))
      // The test starts the second later start: not the program in the
      // foreground, so the app may not take the foreground.
      while (!existsSync(ready) && watch.exitCode === null) await pause(100)
      if (existsSync(ready)) {
        const third = spawn(app!, [folder('third')], { env, stdio: 'ignore' })
        await new Promise((resolve) => third.on('exit', resolve))
        writeFileSync(done, 'done')
      }
      await exited
      const result = JSON.parse(output)
      if (result.skipped) return t.skip(result.skipped)
      assert.deepEqual(result, {
        before: { syntheticAlt: 0, foreground: 'probe' },
        // The program in the foreground started it, and let the app take
        // the foreground.
        fromForeground: { syntheticAlt: 0, foreground: 'app' },
        again: { syntheticAlt: 0, foreground: 'probe' },
        // The app may not take the foreground: its taskbar button flashes,
        // and the probe keeps the foreground.
        fromOther: { syntheticAlt: 0, foreground: 'probe' },
      })
    } finally {
      // The engine of the app runs on as its own process, next to the app.
      spawnSync('taskkill', ['/T', '/F', '/PID', String(first.pid)])
      spawnSync('pwsh', [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dirname(app!)}', 'OrdinalIgnoreCase') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ])
    }
  },
)
