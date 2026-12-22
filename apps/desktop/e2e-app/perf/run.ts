// The performance baseline of the real app on Windows
// (docs/conventions/performance.md). It runs only on the runner of the
// workflow `perf.yml`: the app shows its window there, and the baseline
// drives only its WebView2 through the DevTools port. It writes the result,
// in the form of `result.schema.json`, and a Markdown summary to
// `VVORKFLOW_PERF_OUT`.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import {
  engineIds,
  enginePipes,
  runEnvironment,
  stopRun,
  webviewData,
} from '../profile.ts'
import {
  click,
  compose,
  focusTerminal,
  enter,
  escape,
  insert,
  key,
  letter,
  newTerminal,
  now,
  pageNow,
  pause,
  run,
  scenarioRun,
  start,
  stop,
  stopApps,
  SYLLABLES,
  titles,
  when,
  withText,
  type Started,
} from './app.ts'
import type { Cdp } from './cdp.ts'
import {
  makeLargeFolder,
  NEEDLE,
  QUICK_OPEN,
  touch,
  untouch,
  WIDE,
} from './fixture.ts'
import {
  arrivalOf,
  EngineProbe,
  PAGE_PROBE,
  readTrace,
  tracedAt,
  type Traced,
} from './probe.ts'
import { GROUPS, Processes, type Span } from './processes.ts'
import { summarize, type Stats } from './stats.ts'

const app = process.env.VVORKFLOW_APP
if (!app) throw new Error('VVORKFLOW_APP names no app.')
const port = Number(process.env.VVORKFLOW_WEBVIEW2_PORT ?? 9222)
const out = process.env.VVORKFLOW_PERF_OUT ?? join(tmpdir(), 'vv-perf-out')
const work = mkdtempSync(join(tmpdir(), 'vv-perf-'))
const projects = join(work, 'projects')
const SMALL = 'perf'
const LARGE = 'large'
const large = join(projects, LARGE)
mkdirSync(out, { recursive: true })
mkdirSync(join(projects, SMALL), { recursive: true })
writeFileSync(join(projects, SMALL, 'notes.md'), '# perf\n')

/** One series of samples of a metric (result.schema.json, "series"). */
interface Series {
  scenario: string
  metric: string
  variant?: string
  group?: string
  unit: 'ms' | 'bytes' | 'MB/s' | 'count'
  samples: number[]
  discarded?: number[]
  stats?: Stats
  notes?: string
  /**
   * A part of a total that takes its start and its end from the clocks of
   * two processes: the result keeps it, and the summary leaves it out.
   */
  diagnostic?: boolean
}

const series: Series[] = []
const failures: { scenario: string; message: string }[] = []

function record(entry: Series) {
  const samples = entry.samples.filter(Number.isFinite)
  const stats = summarize(samples)
  series.push({ ...entry, samples, stats })
  console.log(
    `${entry.scenario} ${entry.metric}${entry.variant ? ` ${entry.variant}` : ''}${entry.group ? ` ${entry.group}` : ''}: ` +
      (stats
        ? `median ${stats.median.toFixed(1)} ${entry.unit} (n ${stats.n})`
        : 'no samples'),
  )
}

const bases: string[] = []
let profiles = 0
/** A new profile of the app: its own settings, WebView2 data and engine. */
function profile() {
  const base = join(work, `profile-${++profiles}`)
  mkdirSync(base, { recursive: true })
  bases.push(base)
  const env: NodeJS.ProcessEnv = {
    ...runEnvironment(base),
    VVORKFLOW_ROOT: projects,
  }
  return { base, env }
}

/**
 * Runs a scenario for at most `minutes`, and records its failure without
 * stopping the others. A scenario past its time stops its apps and engines.
 */
async function scenario(
  name: string,
  minutes: number,
  body: () => Promise<void>,
) {
  console.log(`== ${name}`)
  const token = { aborted: false }
  const running = scenarioRun.run(token, body)
  running.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} took more than ${minutes} minutes.`)),
          minutes * 60_000,
        )
      }),
    ])
  } catch (error) {
    token.aborted = true
    stopApps()
    for (const base of bases) stopRun([], base, app!)
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    console.error(`${name} failed: ${message}`)
    failures.push({ scenario: name, message })
  } finally {
    clearTimeout(timer)
  }
}

const processes = new Processes(work)
const track = (started: Started, base: string) =>
  processes.track(started.child.pid, engineIds(base))

const PROJECT = 'section[aria-labelledby="welcome-projects"] button'
/** Waits until the Welcome tab lists a project of the engine: the app is usable. */
const usable = (cdp: Cdp, name: string) =>
  when(cdp, withText(PROJECT, name), 60_000)
const TREE_ITEM = '[role="treeitem"]'

/** Opens a project of the projects root from the Welcome tab. */
async function openProject(cdp: Cdp, name: string, row: string) {
  await usable(cdp, name)
  const clicked = await pageNow(cdp)
  await click(cdp, withText(PROJECT, name))
  return (await when(cdp, withText(TREE_ITEM, row))) - clicked
}

/** Starts the app in `env`, runs `body`, and stops the app and its engine. */
async function withApp<T>(
  { base, env }: ReturnType<typeof profile>,
  body: (started: Started) => Promise<T>,
): Promise<T> {
  const started = await start(app!, port, env)
  try {
    return await body(started)
  } finally {
    await stop(started).catch(() => {})
    stopRun([], base, app!)
  }
}

/** Records the memory and processor time of each group of a span. */
function recordSpan(
  scenarioName: string,
  variant: string,
  spanList: Span[],
  cpu = false,
) {
  for (const group of [...GROUPS, 'total'] as const) {
    record({
      scenario: scenarioName,
      metric: 'memory.private',
      variant,
      group,
      unit: 'bytes',
      samples: spanList.map((span) => span.memory[group].private.median),
    })
    record({
      scenario: scenarioName,
      metric: 'memory.private.max',
      variant,
      group,
      unit: 'bytes',
      samples: spanList.map((span) => span.memory[group].private.max),
    })
    record({
      scenario: scenarioName,
      metric: 'memory.workingSet',
      variant,
      group,
      unit: 'bytes',
      samples: spanList.map((span) => span.memory[group].workingSet.median),
    })
    if (!cpu) continue
    record({
      scenario: scenarioName,
      metric: 'cpu',
      variant,
      group,
      unit: 'ms',
      samples: spanList.map((span) => span.cpu[group]),
    })
    // The part in the kernel only tells where the time goes.
    record({
      scenario: scenarioName,
      metric: 'cpu.kernel',
      variant,
      group,
      unit: 'ms',
      samples: spanList.map((span) => span.kernel[group]),
      diagnostic: true,
    })
  }
}

/** The memory of an idle span of `seconds`, after a pause to settle. */
async function idle(seconds: number) {
  await pause(5000)
  const from = now()
  await pause(seconds * 1000)
  return processes.span(from, now())
}

/**
 * Watches the files that a start makes in the profile `base`: the time when
 * the WebView2 data folder appears, if it was not there, and the time when an
 * engine writes a new record of its pipe, which it writes once it listens.
 */
function watchStart(base: string) {
  const folder = webviewData(base)
  const hadFolder = existsSync(folder)
  const records = () => enginePipes(base).join('\n')
  const before = records()
  const seen: { webviewData?: number; engine?: number } = {}
  const timer = setInterval(() => {
    if (!hadFolder && seen.webviewData === undefined && existsSync(folder))
      seen.webviewData = now()
    if (seen.engine === undefined && records() !== before) seen.engine = now()
  }, 10)
  return { seen, stop: () => clearInterval(timer) }
}

/**
 * The times of the page: the start of its last document, its first answer
 * of the engine (a `request` command of the IPC of Tauri), and its first
 * paint with content.
 */
const PAGE_TIMES = `(() => {
  const at = (time) => performance.timeOrigin + time
  const paint = performance.getEntriesByName('first-contentful-paint')[0]
  const answers = performance
    .getEntriesByType('resource')
    .filter((entry) => /ipc\\.localhost\\/request/.test(entry.name))
    .map((entry) => entry.responseEnd)
  return {
    document: performance.timeOrigin,
    answer: answers.length ? at(Math.min(...answers)) : null,
    paint: paint ? at(paint.startTime) : null,
  }
})()`

/** The phases of S1 from the clock of the page. */
const PAGE_PHASES = new Set(['document', 'engineAnswer', 'paint'])

// S1: from the start of the process to the first usable window, in phases.
await scenario('S1 startup', 12, async () => {
  const runs: Record<string, Record<string, number[]>> = {}
  const once = async (variant: string, own: ReturnType<typeof profile>) => {
    // The engine starts after the page asks for it, so the watch goes on
    // until the window is usable.
    const watch = watchStart(own.base)
    const started = await start(app, port, own.env).catch((error: unknown) => {
      watch.stop()
      throw error
    })
    try {
      await usable(started.cdp, SMALL)
      // The process starts before its page has a clock, so the total takes
      // the clock of the harness at both ends.
      const ready = now()
      watch.stop()
      const page = await started.cdp.evaluate<{
        document: number
        answer: number | null
        paint: number | null
      }>(PAGE_TIMES)
      const phases: Record<string, number | null | undefined> = {
        webviewData: watch.seen.webviewData,
        engine: watch.seen.engine,
        webview: started.webview,
        document: page.document,
        engineAnswer: page.answer,
        paint: page.paint,
        usable: ready,
      }
      const entry = (runs[variant] ??= {})
      for (const [phase, at] of Object.entries(phases))
        (entry[phase] ??= []).push(
          typeof at === 'number' ? at - started.spawned : NaN,
        )
    } finally {
      await stop(started)
    }
  }
  // The first start on the runner, then starts with a new profile each: new
  // WebView2 data and a new engine. The last profile stays for the starts
  // with its data and its engine, and then with its data only.
  let own = profile()
  await once('first', own)
  for (let n = 0; n < 5; n++) {
    stopRun([], own.base, app)
    own = profile()
    await once('cold', own)
  }
  try {
    for (let n = 0; n < 9; n++) await once('warm', own)
    for (let n = 0; n < 5; n++) {
      stopRun([], own.base, app)
      await once('engine stopped', own)
    }
  } finally {
    stopRun([], own.base, app)
  }
  // A warm start has no new WebView2 data, and no new engine either. The
  // times of the page take the clock of the page.
  for (const [variant, entry] of Object.entries(runs))
    for (const [phase, samples] of Object.entries(entry))
      if (samples.some(Number.isFinite))
        record({
          scenario: 'S1',
          metric: `startup.${phase}`,
          variant,
          unit: 'ms',
          samples,
          diagnostic: PAGE_PHASES.has(phase),
        })
})

// S2: the memory of the app, its WebView2 and the engine when idle.
await scenario('S2 idle memory', 8, async () => {
  const own = profile()
  const list: Span[] = []
  for (let n = 0; n < 5; n++)
    list.push(
      await withApp(own, async (started) => {
        await usable(started.cdp, SMALL)
        track(started, own.base)
        return idle(30)
      }),
    )
  recordSpan('S2', 'idle', list)
})

console.log('== the large folder')
const made = await makeLargeFolder(large)
const madeIn = made.write + made.git
console.log(
  `written in ${(made.write / 1000).toFixed(1)} s, git in ${(made.git / 1000).toFixed(1)} s`,
)

/** The count of the changes in the Source Control view, as a condition. */
const changes = (count: number) =>
  `document.querySelector('section[aria-label="Changes"] h3 .tabular-nums')?.textContent === '${count}'`
const SCROLL_TO_END = `(() => {
  let e = document.querySelector('[role="tree"][aria-label="Explorer"]')
  while (e && !/(auto|scroll)/.test(getComputedStyle(e).overflowY)) e = e.parentElement
  if (!e) return false
  e.scrollTop = e.scrollHeight
  return true
})()`

/** The variable of the trace of the parts of a search in the engine. */
const SEARCH_TRACE_VARIABLE = 'VVORKFLOW_SEARCH_TRACE'
/** The parts of a search in its trace, each summed over the readers. */
const SEARCH_PARTS = ['list', 'check', 'open', 'read_ms', 'match'] as const

/**
 * The fields of the last line of the search trace `file` past its line
 * `from`, which the engine writes when a search ends, or undefined when no
 * search ended in 5 s.
 */
async function searchTraceLine(file: string, from: number) {
  const deadline = now() + 5000
  for (;;) {
    const lines = existsSync(file)
      ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
      : []
    const line = lines.slice(from).at(-1)
    if (line)
      return Object.fromEntries(
        [...line.matchAll(/(\w+)=([\d.]+)/g)].map(([, name, value]) => [
          name,
          Number(value),
        ]),
      )
    if (now() > deadline) return undefined
    await pause(50)
  }
}

const traceLines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length
    : 0

// S5: the Explorer, Quick Open, the search and the git status of 100,000 files.
await scenario('S5 large folder', 25, async () => {
  const metrics: Record<string, number[]> = {}
  const add = (metric: string, value: number) =>
    (metrics[metric] ??= []).push(value)
  const notes: string[] = []
  const searches: Span[] = []
  const parts: Record<string, number[]> = {}
  for (let rep = 0; rep < 6; rep++) {
    const values: Record<string, number> = {}
    const own = profile()
    const searchTrace = join(own.base, 'search-trace.log')
    own.env[SEARCH_TRACE_VARIABLE] = searchTrace
    await withApp(own, async (started) => {
      const { cdp } = started
      values['explorer.open'] = await openProject(cdp, LARGE, WIDE)
      track(started, own.base)
      // Each total starts and ends in the clock of the page.
      let at = await pageNow(cdp)
      // The row in the tree item takes the click, as under a pointer.
      await click(cdp, `(${withText(TREE_ITEM, WIDE)}).firstElementChild`)
      const expanded = await cdp.evaluate<string | null>(
        `(${withText(TREE_ITEM, WIDE)})?.getAttribute('aria-expanded') ?? null`,
      )
      if (expanded !== 'true') await key(cdp, 'ArrowRight', 'ArrowRight', 39)
      values['explorer.expand'] =
        (await when(cdp, withText(TREE_ITEM, 'file-90000.txt'))) - at
      at = await pageNow(cdp)
      await cdp.evaluate(SCROLL_TO_END)
      values['explorer.scrollEnd'] =
        (await when(cdp, withText(TREE_ITEM, 'file-99999.txt'))) - at

      await key(cdp, 'p', 'KeyP', 80, ['ctrl'])
      await when(
        cdp,
        `document.activeElement?.getAttribute('role') === 'combobox'`,
      )
      // Quick Open lists the first 20,000 paths in their order, which have
      // this file and not those of `wide`.
      at = await pageNow(cdp)
      await insert(cdp, QUICK_OPEN)
      try {
        values['quickOpen'] =
          (await when(
            cdp,
            withText('[role="option"]', `${QUICK_OPEN}.txt`),
            60_000,
          )) - at
      } catch (error) {
        failures.push({
          scenario: `S5 Quick Open ${rep}`,
          message: String(error),
        })
      }
      await escape(cdp)

      await key(cdp, 'F', 'KeyF', 70, ['ctrl', 'shift'])
      await when(
        cdp,
        `document.querySelector('textarea[aria-label="Search text"]')`,
      )
      // The state of the workspace keeps the text of the last search, which
      // the new text replaces.
      await cdp.evaluate(
        `(() => { const field = document.querySelector('textarea[aria-label="Search text"]'); field.focus(); field.select() })()`,
      )
      await insert(cdp, NEEDLE)
      const traced = traceLines(searchTrace)
      const searched = now()
      at = await pageNow(cdp)
      await enter(cdp)
      values['search.first'] =
        (await when(
          cdp,
          `document.querySelector('[aria-label="Results"] [role="treeitem"]')`,
        )) - at
      values['search.done'] =
        (await when(
          cdp,
          `[...document.querySelectorAll('p[role="status"]')].some((p) => /results? in [\\d,]+ files?/.test(p.textContent))`,
        )) - at
      // The processor time of the search, after the warm-up.
      if (rep > 0) searches.push(processes.span(searched, now()))
      // The parts of the search in the engine, only from an engine that
      // writes them (`crates/vvorkflow-engine/src/search_trace.rs`).
      const trace = await searchTraceLine(searchTrace, traced)
      if (trace && rep > 0)
        for (const part of SEARCH_PARTS)
          (parts[part] ??= []).push(trace[part] ?? NaN)
      if (trace && rep === 0)
        notes.push(
          `search trace: ${trace['files']} files, ${trace['read']} read, ${trace['readers']} readers.`,
        )
      if (rep === 0)
        notes.push(
          `search: ${await cdp.evaluate<string>(`[...document.querySelectorAll('p[role="status"]')].map((p) => p.textContent).join(' ')`)}`,
        )

      at = await pageNow(cdp)
      await key(cdp, 'G', 'KeyG', 71, ['ctrl', 'shift'])
      values['git.status'] = (await when(cdp, changes(1500))) - at
      touch(large)
      at = await pageNow(cdp)
      values['git.afterChange'] = (await when(cdp, changes(2500))) - at
    })
      .catch((error: unknown) =>
        failures.push({ scenario: `S5 ${rep}`, message: String(error) }),
      )
      .finally(() => untouch(large))
    for (const [metric, value] of Object.entries(values))
      if (rep === 0) (metrics[`${metric}#discarded`] ??= []).push(value)
      else add(metric, value)
  }
  for (const [metric, samples] of Object.entries(metrics)) {
    if (metric.endsWith('#discarded')) continue
    record({
      scenario: 'S5',
      metric,
      unit: 'ms',
      samples,
      discarded: metrics[`${metric}#discarded`],
      notes: notes.join(' ') || undefined,
    })
  }
  recordSpan('S5', 'search', searches, true)
  for (const [part, samples] of Object.entries(parts))
    record({
      scenario: 'S5',
      metric: `search.${part.replace('_ms', '')}`,
      unit: 'ms',
      samples,
      // The time of each reader, summed, from the clock of the engine.
      diagnostic: true,
    })
})

// S3: the memory with the large folder and five terminals, and after.
await scenario('S3 loaded memory', 15, async () => {
  const loaded: Span[] = []
  const ended: Span[] = []
  const engine: Span[] = []
  for (let n = 0; n < 5; n++) {
    const own = profile()
    const started = await start(app, port, own.env)
    try {
      await openProject(started.cdp, LARGE, WIDE)
      for (let terminal = 0; terminal < 5; terminal++) {
        await newTerminal(started.cdp)
        await run(started.cdp, 'Get-ChildItem | Select-Object -First 20')
        await pause(2000)
      }
      track(started, own.base)
      loaded.push(await idle(30))
      for (let terminal = 0; terminal < 5; terminal++) {
        await focusTerminal(started.cdp)
        await run(started.cdp, 'exit')
        await pause(3000)
        await key(started.cdp, 'w', 'KeyW', 87, ['ctrl'])
        await pause(500)
      }
      ended.push(await idle(15))
    } finally {
      await stop(started).catch(() => {})
    }
    try {
      engine.push(await idle(10))
    } finally {
      stopRun([], own.base, app)
    }
  }
  recordSpan('S3', 'large folder and 5 terminals', loaded)
  recordSpan('S3', 'after the terminals end', ended)
  recordSpan('S3', 'after the app closes', engine)
})

/** A key that the baseline sent, and when. */
interface Sent {
  at: number
  text: string
  latin?: string
}

/** The keys that a generator got, from its log, against the keys sent. */
function classify(sent: Sent[], received: string) {
  const chars = [...received]
  const counts = { ok: 0, lost: 0, repeated: 0, latin: 0, other: 0 }
  let p = 0
  for (const [index, key] of sent.entries()) {
    if (chars[p] === key.text) {
      counts.ok++
      p++
      while (chars[p] === key.text && sent[index + 1]?.text !== key.text) {
        counts.repeated++
        p++
      }
    } else if (
      key.latin &&
      chars.slice(p, p + key.latin.length).join('') === key.latin
    ) {
      counts.latin++
      p += key.latin.length
    } else counts.lost++
  }
  counts.other = chars.length - p
  return counts
}

/**
 * The time that the echo of each key arrived in the page: the first title
 * with a count of keys at least its number.
 */
function echoes(sent: Sent[], log: [number, string][]) {
  const arrived: number[] = []
  for (const [at, title] of log) {
    const count = Number(/k=(\d+)@/.exec(title)?.[1] ?? 0)
    while (arrived.length < count) arrived.push(at)
  }
  return sent.map((key, index) => (arrived[index] ?? NaN) - key.at)
}

const firstTitle = (log: [number, string][], pattern: RegExp) => {
  for (const [at, title] of log) {
    const match = pattern.exec(title)
    if (match) return { at, match }
  }
}

/** Waits for a title after the first `since` titles of the page. */
async function titleShows(
  cdp: Cdp,
  pattern: RegExp,
  since: number,
  timeout = 600_000,
) {
  const deadline = now() + timeout
  for (;;) {
    const found = firstTitle((await titles(cdp)).slice(since), pattern)
    if (found) return found
    if (now() > deadline) throw new Error(`Timed out: the title ${pattern}`)
    await pause(100)
  }
}

/**
 * Sends a key every 500 ms until `done` is true: letters, Korean, or both.
 * Fails after `limit` ms.
 */
async function sendKeys(
  cdp: Cdp,
  kind: 'ascii' | 'ime' | 'both',
  done: () => Promise<boolean>,
  limit: number,
  direct?: (text: string) => Promise<unknown>,
) {
  const sent: Sent[] = []
  const deadline = now() + limit
  for (let n = 0; !(await done()); n++) {
    if (now() > deadline)
      throw new Error(`The generator did not finish in ${limit / 1000} s.`)
    const korean = kind === 'ime' || (kind === 'both' && n % 2 === 1)
    if (korean) {
      const syllable = SYLLABLES[n % SYLLABLES.length]
      const at = await compose(cdp, syllable)
      sent.push({ at, text: syllable.text, latin: syllable.latin })
    } else {
      const char = String.fromCharCode(97 + (n % 26))
      // The echo ends in the page, so it starts in the clock of the page.
      const at = await pageNow(cdp)
      await (direct ? direct(char) : letter(cdp, char))
      sent.push({ at, text: char })
    }
    await pause(500)
  }
  return sent
}

const GENERATORS = import.meta.dirname
let generated = 0

/** The variable of the input trace of the app core and the engine. */
const TRACE_VARIABLE = 'VVORKFLOW_INPUT_TRACE'
/** The file of the input trace of the profile in `base`. */
const inputTrace = (base: string) => join(base, 'input-trace.log')

/** The ids of the sessions of the engine of a probe. */
const sessionIds = async (engine: EngineProbe) =>
  ((await engine.request('session.list', {})) as { id: string }[]).map(
    (session) => session.id,
  )

/**
 * Attaches the engine probe of the run in `base` to the session of the next
 * terminal, which `open` opens, and turns the page probe on.
 */
async function attachProbes(cdp: Cdp, base: string, open: () => Promise<void>) {
  const engine = await EngineProbe.open(base)
  try {
    const known = new Set(await sessionIds(engine))
    await open()
    const deadline = now() + 10_000
    let session: string | undefined
    while (!session) {
      if (now() > deadline) throw new Error('The terminal has no new session.')
      session = (await sessionIds(engine)).find((id) => !known.has(id))
      if (!session) await pause(50)
    }
    await engine.request('session.attach', { session })
    if (!(await cdp.evaluate<boolean>(PAGE_PROBE)))
      throw new Error('The page probe found no callbacks of Tauri.')
    await cdp.evaluate(`window.__vvProbeReset(); window.__vvProbe = true`)
    return { engine, session }
  } catch (error) {
    engine.close()
    throw error
  }
}

/** Turns the page probe off, and gives its arrivals and those of `engine`. */
async function detachProbes(cdp: Cdp, engine: EngineProbe) {
  engine.close()
  const page = await cdp.evaluate<[number, number][]>(
    `(() => { window.__vvProbe = false; return window.__vvFrames.list })()`,
  )
  return { engine: engine.arrivals.list, page }
}

/**
 * Runs a generator in a new terminal, and closes the terminal after it. With
 * `probe`, the profile of the app, the probes of the echo path watch it, and
 * the input trace of that profile gives the parts of the input path. The
 * keys come from the page, or with `direct` from the probe client of the
 * engine, with no page and no app core on their path.
 */
async function generate(
  started: Started,
  script: string,
  args: string[],
  name: string,
  keys: 'none' | 'ascii' | 'ime' | 'both' | 'direct',
  probe?: string,
) {
  const { cdp } = started
  const log = join(work, `${name}-${++generated}.json`)
  const before = (await titles(cdp)).length
  const fresh = async () => (await titles(cdp)).slice(before)
  const attached = probe
    ? await attachProbes(cdp, probe, () => newTerminal(cdp))
    : (await newTerminal(cdp), undefined)
  const engine = attached?.engine
  const direct =
    keys === 'direct' && attached
      ? (text: string) =>
          attached.engine.request('session.write', {
            session: attached.session,
            data: Buffer.from(text).toString('base64'),
          })
      : undefined
  await run(
    cdp,
    `node "${join(GENERATORS, script)}" ${args.join(' ')} "${log}"`,
  )
  await titleShows(cdp, new RegExp(`vvperf ${name}`), before, 60_000)
  let finished = false
  const sent =
    keys === 'none'
      ? []
      : await sendKeys(
          cdp,
          keys === 'direct' ? 'ascii' : keys,
          async () => {
            finished ||= Boolean(
              firstTitle(await fresh(), /done=|vvperf \w+ exit/),
            )
            return finished
          },
          300_000,
          direct,
        )
  await titleShows(cdp, new RegExp(`vvperf ${name} exit`), before)
  const shown = await fresh()
  const probes = engine ? await detachProbes(cdp, engine) : undefined
  const result = JSON.parse(readFileSync(log, 'utf8')) as {
    start: number
    done?: number
    end?: number
    bytes?: number
    frames?: number
    /**
     * The time of each read, its text, when the console took its echo, and
     * the time of the generator in its own writes since the read before.
     */
    keys: [number, string, (number | null)?, number?][]
  }
  await focusTerminal(cdp)
  await run(cdp, 'exit')
  await pause(2000)
  await key(cdp, 'w', 'KeyW', 87, ['ctrl'])
  await pause(500)
  const echo = echoes(sent, shown)
  const trace =
    probe && sent.length ? readTrace(inputTrace(probe), sent[0].at - 1) : []
  return {
    result,
    shown,
    sent,
    echo,
    stages: probes && stages(sent, echo, result.keys, probes, trace),
    errors: classify(sent, result.keys.map(([, text]) => text).join('')),
  }
}

/** The parts of the echo path, in the order that an echo takes them. */
const STAGES = [
  'input',
  'input.page',
  'input.core',
  'input.engine',
  'input.read',
  'blocked',
  'console',
  'engine',
  'app',
  'terminal',
] as const
type Stage = (typeof STAGES)[number]

/**
 * The time of each key in each part of the echo path: from the page to the
 * read of the generator (`input`), from the read to the console that takes
 * the echo (`console`), from the console to the engine that sends the echo
 * (`engine`), from the engine to the stream of the page (`app`), and from the
 * stream to the title of the tab (`terminal`). The input trace splits
 * `input`: from the page to the app core (`input.page`), from the app core,
 * or from the probe client of direct keys, to the engine (`input.core`),
 * from the engine to its write into the PTY (`input.engine`), and from that
 * write to the read of the generator (`input.read`). `blocked` is the time
 * of the generator in its own writes before the read.
 */
function stages(
  sent: Sent[],
  echo: number[],
  reads: [number, string, (number | null)?, number?][],
  probes: { engine: [number, number][]; page: [number, number][] },
  trace: Traced[],
): Record<Stage, number>[] {
  const read: number[] = []
  const written: number[] = []
  const blocked: number[] = []
  let count = 0
  for (const [at, text, wrote, busy] of reads) {
    count += [...text].length
    while (read.length < Math.min(count, sent.length)) {
      read.push(at)
      written.push(wrote ?? NaN)
      blocked.push(busy ?? NaN)
    }
  }
  const engineAt = arrivalOf(probes.engine, sent.length)
  const pageAt = arrivalOf(probes.page, sent.length)
  const [core, received, pty] = ['app', 'engine', 'pty'].map((part) =>
    tracedAt(trace, part, sent),
  )
  return sent.map((key, index) => ({
    input: (read[index] ?? NaN) - key.at,
    'input.page': core[index] - key.at,
    'input.core':
      received[index] - (Number.isNaN(core[index]) ? key.at : core[index]),
    'input.engine': pty[index] - received[index],
    'input.read': (read[index] ?? NaN) - pty[index],
    blocked: blocked[index] ?? NaN,
    console: (written[index] ?? NaN) - (read[index] ?? NaN),
    engine: engineAt[index] - (written[index] ?? NaN),
    app: pageAt[index] - engineAt[index],
    terminal: key.at + echo[index] - pageAt[index],
  }))
}

/**
 * Records the echo latency of each kind of key, the time of each part of
 * its path when the probes watched it, and the input errors.
 */
function recordKeys(
  scenarioName: string,
  variant: string,
  runs: {
    sent: Sent[]
    echo: number[]
    stages?: Record<Stage, number>[]
    errors: ReturnType<typeof classify>
  }[],
) {
  for (const kind of ['ascii', 'ime'] as const) {
    const ofKind = (_: unknown, index: number, sent: Sent[]) =>
      (sent[index].latin !== undefined) === (kind === 'ime')
    const latencies = runs.flatMap(({ sent, echo }) =>
      echo.filter((_, index) => ofKind(_, index, sent)),
    )
    if (!latencies.length) continue
    record({
      scenario: scenarioName,
      metric: `echo.${kind}`,
      variant,
      unit: 'ms',
      samples: latencies,
    })
    for (const stage of STAGES) {
      const samples = runs.flatMap(({ sent, stages }) =>
        (stages ?? [])
          .filter((_, index) => ofKind(_, index, sent))
          .map((parts) => parts[stage])
          .filter(Number.isFinite),
      )
      if (samples.length)
        record({
          scenario: scenarioName,
          metric: `echo.${kind}.${stage}`,
          variant,
          unit: 'ms',
          samples,
          diagnostic: true,
        })
    }
  }
  for (const error of ['lost', 'repeated', 'latin', 'other'] as const)
    record({
      scenario: scenarioName,
      metric: `input.${error}`,
      variant,
      unit: 'count',
      samples: runs.map((run) => run.errors[error]),
    })
}

// S4: the output of 50 MB into one terminal, and S4b: keys and Korean IME
// edits while it runs.
await scenario('S4 terminal output', 30, async () => {
  const own = profile()
  own.env[TRACE_VARIABLE] = inputTrace(own.base)
  await withApp(own, async (started) => {
    await openProject(started.cdp, SMALL, 'notes.md')
    track(started, own.base)
    // The keys go to a generator that yields, as a TUI does, so that S4b
    // measures the terminal. The blocking generator, which holds the keys
    // itself, and the keys straight to the engine are for comparison.
    for (const [variant, keys, mode] of [
      ['ascii', 'none', 'block'],
      ['ansi', 'none', 'block'],
      ['ascii with keys', 'ascii', 'yield'],
      ['ascii with Korean IME', 'ime', 'yield'],
      ['ascii with keys, blocking generator', 'ascii', 'block'],
      ['ascii with keys to the engine', 'direct', 'yield'],
    ] as const) {
      const throughput: number[] = []
      const spanList: Span[] = []
      const runs = []
      for (let n = 0; n < 5; n++) {
        const flood = await generate(
          started,
          'flood.mjs',
          [variant.startsWith('ansi') ? 'ansi' : 'ascii', '50', mode],
          'flood',
          keys,
          keys === 'none' ? undefined : own.base,
        ).catch((error: unknown) => {
          failures.push({
            scenario: `S4 ${variant} ${n}`,
            message: String(error),
          })
        })
        if (!flood) continue
        // From the first title of the output to its last, both in the clock
        // of the page.
        const begun = firstTitle(flood.shown, /vvperf flood start=/)
        const done = firstTitle(flood.shown, /done=/)
        if (begun && done && flood.result.bytes)
          throughput.push(
            flood.result.bytes / 1024 / 1024 / ((done.at - begun.at) / 1000),
          )
        spanList.push(processes.span(flood.result.start, done?.at ?? now()))
        runs.push(flood)
      }
      record({
        scenario: 'S4',
        metric: 'throughput',
        variant,
        unit: 'MB/s',
        samples: throughput,
      })
      recordSpan('S4', variant, spanList, true)
      if (keys !== 'none') recordKeys('S4b', variant, runs)
    }
  })
})

// S4c: the load of an agent's TUI, which draws the whole screen 30 times a
// second for 30 s, with keys and Korean IME edits.
await scenario('S4c agent TUI', 12, async () => {
  const own = profile()
  await withApp(own, async (started) => {
    await openProject(started.cdp, SMALL, 'notes.md')
    track(started, own.base)
    const lags: number[] = []
    const spanList: Span[] = []
    const runs = []
    for (let n = 0; n < 5; n++) {
      const tui = await generate(
        started,
        'tui.mjs',
        ['30', '30'],
        'tui',
        'both',
      ).catch((error: unknown) => {
        failures.push({ scenario: `S4c ${n}`, message: String(error) })
      })
      if (!tui) continue
      const seen = new Set<number>()
      for (const [at, title] of tui.shown) {
        const match = /f=(\d+)@([\d.]+)/.exec(title)
        if (!match || seen.has(Number(match[1]))) continue
        seen.add(Number(match[1]))
        lags.push(at - Number(match[2]))
      }
      spanList.push(processes.span(tui.result.start, tui.result.end ?? now()))
      runs.push(tui)
    }
    // The time of a frame comes from the generator, and its arrival from
    // the page.
    record({
      scenario: 'S4c',
      metric: 'frame.lag',
      unit: 'ms',
      samples: lags,
      diagnostic: true,
    })
    recordSpan('S4c', 'agent TUI', spanList, true)
    recordKeys('S4c', 'agent TUI', runs)
  })
})

await processes.stop()

/** The version of WebView2 from its key, or unknown. */
function webviewVersion() {
  const result = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-Command',
      `(Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}').pv`,
    ],
    { encoding: 'utf8' },
  )
  return result.stdout.trim() || 'unknown'
}

const result = {
  schema: 1,
  run: {
    commit:
      process.env.GITHUB_SHA ??
      spawnSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim(),
    ref: process.env.GITHUB_REF_NAME ?? null,
    build: 'release',
    workflowRun: process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null,
    finishedAt: new Date().toISOString(),
    fixture: { files: 100_000, madeInMs: madeIn },
  },
  environment: {
    os: 'windows',
    osVersion: release(),
    arch: process.arch,
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryBytes: totalmem(),
    runner: process.env.ImageOS
      ? {
          image: process.env.ImageOS,
          version: process.env.ImageVersion ?? null,
        }
      : null,
    webview: { name: 'WebView2', version: webviewVersion() },
    sampleIntervalMs: 1000,
  },
  engine: { location: 'local', transport: 'pipe', host: null },
  series,
  failures,
}
writeFileSync(
  join(out, 'perf-windows.json'),
  `${JSON.stringify(result, null, 2)}\n`,
)

const format = (value: number, unit: Series['unit']) =>
  unit === 'bytes'
    ? `${(value / 1024 / 1024).toFixed(1)} MiB`
    : `${value.toFixed(unit === 'count' ? 0 : 1)}${unit === 'count' ? '' : ` ${unit}`}`
const lines = [
  '## Performance baseline on Windows',
  '',
  `${result.environment.cpu}, ${result.environment.cores} cores, ${(result.environment.memoryBytes / 1024 ** 3).toFixed(0)} GiB, WebView2 ${result.environment.webview.version}, commit ${result.run.commit.slice(0, 7)}.`,
  '',
  '| Scenario | Metric | Variant | Group | n | Median | Min | Max | p90 | CV |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...series
    .filter(
      ({ metric, diagnostic }) =>
        !diagnostic &&
        !metric.endsWith('.max') &&
        metric !== 'memory.workingSet',
    )
    .map(({ scenario: id, metric, variant, group, unit, stats }) =>
      stats
        ? `| ${id} | ${metric} | ${variant ?? ''} | ${group ?? ''} | ${stats.n} | ${format(stats.median, unit)} | ${format(stats.min, unit)} | ${format(stats.max, unit)} | ${format(stats.p90, unit)} | ${(stats.cv * 100).toFixed(0)}% |`
        : `| ${id} | ${metric} | ${variant ?? ''} | ${group ?? ''} | 0 | | | | | |`,
    ),
  '',
  ...(failures.length
    ? [
        '### Failures',
        '',
        ...failures.map(
          ({ scenario: id, message }) => `- ${id}: ${message.split('\n')[0]}`,
        ),
      ]
    : []),
]
writeFileSync(join(out, 'summary.md'), `${lines.join('\n')}\n`)
console.log(lines.join('\n'))
if (existsSync(work)) console.log(`work folder: ${work}`)
process.exit(failures.length ? 1 : 0)
