// A later start of the app on Windows hands its folders to the running app,
// which takes the foreground only as Windows allows, and never presses a key
// to take it (docs/architecture/workbench.md, "Workspace windows"). A pressed
// Alt key can end a composition of the IME in the window of another program.
// It runs on Windows with `VVORKFLOW_APP`, only on a CI runner: it takes the
// foreground and presses keys, so it does nothing when the user gave input in
// the last 5 minutes.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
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

/** What the probe saw after a later start. */
interface Step {
  syntheticAlt: number
  foreground: 'probe' | 'app' | 'other'
  flashed: boolean
}

/**
 * Stops the processes that the test started, and the engine of its own
 * profile by the process id in the record of its pipe, after a check that
 * the process runs the app or its engine.
 */
function stop(started: ChildProcess[], profile: string) {
  // A child that exited is never stopped: its process id can belong to
  // another program by now.
  for (const child of started)
    if (child.pid && child.exitCode === null && child.signalCode === null)
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)])
  const ids = readdirSync(profile, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.pipe'))
    .map((file) =>
      Number(readFileSync(join(profile, file), 'utf8').split('\n')[1]),
    )
    .filter((id) => Number.isInteger(id) && id > 0)
  if (!ids.length) return
  const programs = [app!, join(dirname(app!), 'vvorkflow-server.exe')]
    .map((path) => `'${path.replaceAll("'", "''")}'`)
    .join(',')
  spawnSync('pwsh', [
    '-NoProfile',
    '-Command',
    `foreach ($id in @(${ids.join(',')})) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if ($p -and @(${programs}) -contains $p.ExecutablePath) { Stop-Process -Id $id -Force } }`,
  ])
}

test(
  'a handed start takes the foreground only as Windows allows, and presses no key',
  { skip: !app || process.platform !== 'win32', timeout: 180_000 },
  async (t) => {
    // Nothing starts while the user works at this computer.
    const check = spawnSync('pwsh', ['-NoProfile', '-File', probe, '-Check'], {
      encoding: 'utf8',
    })
    // An idle time that the check cannot tell counts as not idle.
    let idle = -1
    try {
      idle = Number((JSON.parse(check.stdout) as { idle: unknown }).idle)
    } catch {}
    if (!(idle >= 0)) return t.skip('the idle time is unknown')
    if (idle < 300) return t.skip(`the user gave input ${idle} s ago`)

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
    const started: ChildProcess[] = []
    const first = spawn(app!, [folder('first')], { env, stdio: 'ignore' })
    started.push(first)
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
      started.push(watch)
      let output = ''
      watch.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
      const exited = new Promise((resolve) => watch.on('exit', resolve))
      // The test starts the second later start: not the program in the
      // foreground, so Windows decides whether the app gets the foreground.
      while (!existsSync(ready) && watch.exitCode === null) await pause(100)
      if (existsSync(ready)) {
        const third = spawn(app!, [folder('third')], { env, stdio: 'ignore' })
        started.push(third)
        await new Promise((resolve) => third.on('exit', resolve))
        writeFileSync(done, 'done')
      }
      await exited
      const result = JSON.parse(output)
      if (result.skipped) return t.skip(result.skipped)
      // An observation that did not start is a failure, not a zero.
      assert.equal(
        result.unavailable,
        undefined,
        `the probe could not observe: ${result.unavailable}`,
      )
      t.diagnostic(`foreground lock timeout: ${result.lockTimeout} ms`)
      const steps: Record<string, Step | undefined> = {
        before: result.before,
        fromForeground: result.fromForeground,
        again: result.again,
        fromOther: result.fromOther,
      }
      for (const [name, step] of Object.entries(steps))
        assert.equal(step?.syntheticAlt, 0, `${name}: a synthetic Alt key`)
      assert.equal(steps.before!.foreground, 'probe')
      // The program in the foreground started it and let the app take the
      // foreground.
      assert.equal(steps.fromForeground!.foreground, 'app')
      assert.equal(steps.again!.foreground, 'probe')
      // Windows grants the foreground, as when its foreground lock has run
      // out, or refuses it, and then the taskbar button of the app flashes.
      const other = steps.fromOther!
      if (other.foreground === 'app') {
        t.diagnostic(
          'from another program: Windows gave the app the foreground',
        )
      } else {
        assert.equal(other.foreground, 'probe', 'from another program')
        assert.ok(
          other.flashed,
          'from another program: Windows refused, and no taskbar button flashed',
        )
        t.diagnostic(
          'from another program: Windows refused, and the taskbar button flashed',
        )
      }
    } finally {
      stop(started, env.LOCALAPPDATA)
    }
  },
)
