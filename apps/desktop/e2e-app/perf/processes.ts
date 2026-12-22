// The process samples of the performance baseline
// (docs/conventions/performance.md): sampler.ps1 writes them, and the
// baseline reads the memory and the processor time of each group of
// processes in a span of time.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Group = 'app' | 'webview' | 'engine' | 'sessions'
export const GROUPS: Group[] = ['app', 'webview', 'engine', 'sessions']

interface Sample {
  t: number
  root: number
  pid: number
  name: string
  ws: number
  private: number
  cpu: number
  kernel: number
}

/** The memory of a group in a span: the median and the largest sum. */
export interface Memory {
  private: { median: number; max: number }
  workingSet: { median: number; max: number }
}

export interface Span {
  memory: Record<Group | 'total', Memory>
  /** The processor time of each group in the span, in ms. */
  cpu: Record<Group | 'total', number>
  /** The part of `cpu` in the kernel, such as opens and reads of files. */
  kernel: Record<Group | 'total', number>
}

/**
 * The group of a process: the app, its WebView2, the engine, or a process
 * of the sessions of the engine, such as a shell.
 */
function groupOf(sample: Sample, engines: ReadonlySet<number>): Group {
  const name = sample.name.toLowerCase()
  if (name === 'msedgewebview2') return 'webview'
  if (name === 'vvorkflow-server') return 'engine'
  return engines.has(sample.root) ? 'sessions' : 'app'
}

const middle = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0
}

/** The sampler of the processes of a run, until `stop`. */
export class Processes {
  private readonly out: string
  private readonly roots: string
  private readonly stopFile: string
  private readonly child: ChildProcess
  private readonly engines = new Set<number>()

  constructor(folder: string, interval = 1000) {
    this.out = join(folder, 'samples.jsonl')
    this.roots = join(folder, 'roots')
    this.stopFile = join(folder, 'stop')
    writeFileSync(this.roots, '')
    this.child = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        join(import.meta.dirname, 'sampler.ps1'),
        '-Out',
        this.out,
        '-Roots',
        this.roots,
        '-Stop',
        this.stopFile,
        '-Interval',
        String(interval),
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    )
  }

  /** Samples the app `app` and the engines `engines` from now on. */
  track(app: number | undefined, engines: number[]) {
    for (const engine of engines) this.engines.add(engine)
    // The engines go first: a process belongs to the first tree that has it,
    // and an engine that the app started is in the tree of the app too.
    const ids = [...engines, ...(app ? [app] : [])]
    writeFileSync(this.roots, ids.join('\n'))
  }

  /** The memory and the processor time of each group from `from` to `to`. */
  span(from: number, to: number): Span {
    const samples = existsSync(this.out)
      ? readFileSync(this.out, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Sample)
          .filter((sample) => sample.t >= from && sample.t <= to)
      : []
    const keys = [...GROUPS, 'total'] as const
    const ticks = new Map<
      number,
      Record<string, { private: number; ws: number }>
    >()
    type Times = Pick<Sample, 'cpu' | 'kernel'>
    const cpu = new Map<number, { group: Group; first: Times; last: Times }>()
    for (const sample of samples) {
      const group = groupOf(sample, this.engines)
      const tick =
        ticks.get(sample.t) ??
        Object.fromEntries(keys.map((key) => [key, { private: 0, ws: 0 }]))
      ticks.set(sample.t, tick)
      for (const key of [group, 'total']) {
        tick[key].private += sample.private
        tick[key].ws += sample.ws
      }
      const seen = cpu.get(sample.pid)
      if (seen) seen.last = sample
      else cpu.set(sample.pid, { group, first: sample, last: sample })
    }
    const all = [...ticks.values()]
    const memory = Object.fromEntries(
      keys.map((key) => {
        const privates = all.map((tick) => tick[key].private)
        const sets = all.map((tick) => tick[key].ws)
        return [
          key,
          {
            private: {
              median: middle(privates),
              max: Math.max(0, ...privates),
            },
            workingSet: { median: middle(sets), max: Math.max(0, ...sets) },
          },
        ]
      }),
    ) as Record<Group | 'total', Memory>
    const zero = () =>
      Object.fromEntries(keys.map((key) => [key, 0])) as Record<
        Group | 'total',
        number
      >
    const [time, kernel] = [zero(), zero()]
    for (const { group, first, last } of cpu.values()) {
      for (const key of [group, 'total'] as const) {
        time[key] += last.cpu - first.cpu
        kernel[key] += last.kernel - first.kernel
      }
    }
    return { memory, cpu: time, kernel }
  }

  /** Stops the sampler, at the latest after its next sample. */
  async stop() {
    writeFileSync(this.stopFile, '')
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) return resolve()
      const timer = setTimeout(() => {
        this.child.kill()
        resolve()
      }, 10_000)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}
