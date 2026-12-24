// The folders of one run of the tests of the real app, in place of the
// folders of the user, so that the apps of the run have their own settings,
// WebView2 data and engine (docs/conventions/tooling.md, rule 18).
import { spawnSync, type ChildProcess } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

/** The folder of the user of a run on Windows. */
const home = (base: string) => join(base, 'home')
/** LOCALAPPDATA of a run on Windows, where an engine has its endpoint. */
const localAppData = (base: string) => join(home(base), 'AppData', 'Local')

/** The folder of the WebView2 data of the app in a run on Windows. */
export const webviewData = (base: string) =>
  join(localAppData(base), 'io.github.vulpes-facility.vvorkflow', 'EBWebView')

/** The folder of the records of the engines of a run on Windows. */
export const engineRecords = (base: string) =>
  join(localAppData(base), 'vvorkflow')

/**
 * The environment of the apps and their engines of one run, with its
 * folders in `base`: the projects root, and the folders of the user. Linux
 * reads the XDG variables. Windows reads the folders of the profile from
 * USERPROFILE, APPDATA and LOCALAPPDATA, and the engine has its endpoint in
 * LOCALAPPDATA. The variables of a vvorkflow terminal that runs the tests do
 * not pass on.
 */
export function runEnvironment(base: string): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^VVORKFLOW/i.test(key)),
  )
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    VVORKFLOW_ROOT: join(base, 'projects'),
    XDG_RUNTIME_DIR: join(base, 'run'),
    XDG_CONFIG_HOME: join(base, 'config'),
    XDG_DATA_HOME: join(base, 'data'),
    ...(process.platform === 'win32' && {
      HOME: home(base),
      USERPROFILE: home(base),
      APPDATA: join(home(base), 'AppData', 'Roaming'),
      LOCALAPPDATA: localAppData(base),
      TEMP: join(base, 'tmp'),
      TMP: join(base, 'tmp'),
    }),
  }
  for (const folder of [
    env.VVORKFLOW_ROOT,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.TEMP,
  ])
    if (folder) mkdirSync(folder, { recursive: true })
  mkdirSync(env.XDG_RUNTIME_DIR!, { recursive: true, mode: 0o700 })
  return env
}

/**
 * The process ids of the engines of a run on Windows, from the records of
 * their pipes, `engine-<version>.pipe` in the endpoint folder of the run
 * (docs/architecture/engine.md, "Engine process"). Each engine writes its
 * process id on the second line of the record.
 */
export function engineIds(base: string): number[] {
  const endpoints = engineRecords(base)
  if (!existsSync(endpoints)) return []
  return readdirSync(endpoints)
    .filter((file) => /^engine-.+\.pipe$/.test(file))
    .map((file) => {
      try {
        return Number(
          readFileSync(join(endpoints, file), 'utf8').split('\n')[1],
        )
      } catch {
        return NaN
      }
    })
    .filter((id) => Number.isInteger(id) && id > 0)
}

/**
 * The last lines of the log of each engine of a run on Windows,
 * `engine-<version>.log` in the endpoint folder of the run, for the message
 * of a failure.
 */
export function engineLogs(base: string, lines = 20): string {
  const endpoints = engineRecords(base)
  if (!existsSync(endpoints)) return 'no engine folder'
  const logs = readdirSync(endpoints).filter((file) =>
    /^engine-.+\.log$/.test(file),
  )
  if (!logs.length) return 'no engine log'
  return logs
    .map((file) => {
      let text: string
      try {
        text = readFileSync(join(endpoints, file), 'utf8')
      } catch (thrown) {
        text = String(thrown)
      }
      return `${file}:\n${text.trimEnd().split('\n').slice(-lines).join('\n')}`
    })
    .join('\n')
}

/**
 * Facts of the engine logs of a run, for a report that may reach a public
 * log: the size of at most four logs, and the count of panics in the last
 * 64 KiB of each. It never gives their text.
 */
export function engineLogFacts(base: string): string {
  try {
    const endpoints = engineRecords(base)
    const logs = readdirSync(endpoints)
      .filter((file) => /^engine-.+\.log$/.test(file))
      .slice(0, 4)
    if (!logs.length) return 'no engine log'
    return logs
      .map((file) => {
        const path = join(endpoints, file)
        const size = statSync(path).size
        const tail = Buffer.alloc(Math.min(size, 64 * 1024))
        const handle = openSync(path, 'r')
        try {
          readSync(handle, tail, 0, tail.length, size - tail.length)
        } finally {
          closeSync(handle)
        }
        const panics = tail.toString('utf8').split('panicked').length - 1
        return `${file}: ${size} bytes, ${panics} panics in the last ${tail.length}`
      })
      .join('\n')
  } catch {
    return 'the engine logs are not available'
  }
}

/** The pipe names of the engines of a run on Windows, as `engineIds` reads them. */
export function enginePipes(base: string): string[] {
  const endpoints = engineRecords(base)
  if (!existsSync(endpoints)) return []
  return readdirSync(endpoints)
    .filter((file) => /^engine-.+\.pipe$/.test(file))
    .flatMap((file) => {
      try {
        const [pipe] = readFileSync(join(endpoints, file), 'utf8').split('\n')
        return pipe.startsWith('\\\\.\\pipe\\') ? [pipe.trim()] : []
      } catch {
        return []
      }
    })
}

/** The process ids of `ids` that run `programs`, on Windows. */
export function running(ids: number[], programs: string[]): number[] {
  if (!ids.length) return []
  const list = programs.map((path) => `'${path.replaceAll("'", "''")}'`)
  const result = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-Command',
      `foreach ($id in @(${ids.join(',')})) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if ($p -and @(${list.join(',')}) -contains $p.ExecutablePath) { $id } }`,
    ],
    { encoding: 'utf8' },
  )
  return result.stdout
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter((id) => ids.includes(id))
}

/**
 * Stops what a run started, and nothing else: the processes in `started`
 * that still run, and the engines of the run. On Windows, an engine is the
 * process id in the record of its pipe in the endpoint folder of the run
 * (`engineIds`), after a check that it runs the engine of `app`, with the
 * shells of its sessions. On Linux, an engine is a process whose
 * environment has the runtime folder of the run. An engine keeps running after its app
 * closes, and a later run would otherwise meet it.
 */
export function stopRun(started: ChildProcess[], base: string, app: string) {
  // A child that exited is never stopped: its process id can belong to
  // another program by now.
  for (const child of started)
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32')
        spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)])
      else child.kill()
    }
  if (process.platform === 'win32') {
    const engine = join(dirname(app), 'vvorkflow-server.exe')
    for (const id of running(engineIds(base), [engine]))
      spawnSync('taskkill', ['/T', '/F', '/PID', String(id)])
    return
  }
  if (process.platform !== 'linux') return
  const mark = `XDG_RUNTIME_DIR=${join(base, 'run')}`
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const environment = readFileSync(`/proc/${pid}/environ`, 'utf8').split(
        '\0',
      )
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (environment.includes(mark) && command.includes('vvorkflow-server'))
        process.kill(Number(pid))
    } catch {
      // The process ended, or belongs to another user.
    }
  }
}
