// The macOS check of the app core with WKWebView, which no WebDriver drives:
// the app runs with the page of `macos-page/` in the place of the web UI,
// built with `macos-page/tauri.json`. The page plays and seeks videos from
// the scheme `vvfile` (docs/architecture.md, "Ranges", rule 7), and opens a
// page of the browser panel, whose place on the screen the test reads from
// screen captures ("Browser panel"). Without `VVORKFLOW_MACOS_APP`, the test
// does nothing.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { print } from './probe/server.ts'
import { until } from './webdriver.ts'

/** The app core, built with the page of the check. */
const app = process.env.VVORKFLOW_MACOS_APP
const video = process.env.VVORKFLOW_LONG_VIDEO
/** The port that the page and its CSP name. */
const port = 47123

/** A page for the browser panel, all green, which tells its size and visibility. */
const child = `<!doctype html>
<meta charset="utf-8">
<title>vv page</title>
<style>html, body { margin: 0; height: 100%; background: #00ff00 }</style>
<script>
  const tell = () =>
    fetch('/state?' + new URLSearchParams({
      width: innerWidth,
      height: innerHeight,
      visibility: document.visibilityState,
    }))
  addEventListener('load', tell)
  addEventListener('resize', tell)
  document.addEventListener('visibilitychange', tell)
</script>`

interface Window {
  devicePixelRatio: number
  screenX: number
  screenY: number
  innerWidth: number
  innerHeight: number
  outerWidth: number
  outerHeight: number
}

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** The red, green, and blue of each point of a screen capture. */
interface Capture {
  /** The pixels of the capture for each point of the screen. */
  scale: number
  /** The size of the display, in points. */
  width: number
  height: number
  color(x: number, y: number): [number, number, number]
}

/**
 * Captures the main display as a BMP file in `folder`, with `scale` pixels
 * for each point.
 */
function capture(folder: string, scale: number, name: string): Capture {
  const file = join(folder, `${name}.bmp`)
  const made = spawnSync('screencapture', ['-x', '-m', '-t', 'bmp', file])
  assert.equal(made.status, 0, `screencapture: ${made.stderr}`)
  const data = readFileSync(file)
  const start = data.readUInt32LE(10)
  const width = data.readInt32LE(18)
  const height = data.readInt32LE(22)
  const bytes = data.readUInt16LE(28) / 8
  assert.ok(bytes === 3 || bytes === 4, `a capture of ${bytes * 8} bits`)
  // Each row takes a multiple of 4 bytes.
  const row = Math.ceil((width * bytes) / 4) * 4
  const rows = Math.abs(height)
  return {
    scale,
    width: width / scale,
    height: rows / scale,
    color(x, y) {
      const column = Math.round(x * scale)
      const line = Math.round(y * scale)
      // A positive height stores the rows from the bottom.
      const stored = height > 0 ? rows - 1 - line : line
      const at = start + stored * row + column * bytes
      return [data[at + 2], data[at + 1], data[at]]
    },
  }
}

/**
 * The top left of the web content on the display, in points: the first row
 * and the first column with the magenta of the window.
 */
function contentOrigin(shot: Capture) {
  let x = Infinity
  let y = Infinity
  for (let row = 0; row < shot.height; row += 1)
    for (let column = 0; column < Math.min(x, shot.width); column += 1)
      if (magenta(shot.color(column, row))) {
        if (y === Infinity) y = row
        x = column
        break
      }
  assert.ok(x < Infinity, 'the capture shows the window')
  return { x, y }
}

const green = ([red, greenness, blue]: [number, number, number]) =>
  greenness > 160 && red < 100 && blue < 100
const magenta = ([red, greenness, blue]: [number, number, number]) =>
  red > 160 && blue > 160 && greenness < 100

/**
 * The points around the edges of the page, 6 points inside and outside
 * each one, with the color that each must have.
 */
function edges(bounds: Bounds) {
  const middleX = bounds.x + bounds.width / 2
  const middleY = bounds.y + bounds.height / 2
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  return [
    { name: 'middle', x: middleX, y: middleY, page: true },
    { name: 'inside the top', x: middleX, y: bounds.y + 6, page: true },
    { name: 'above the top', x: middleX, y: bounds.y - 6, page: false },
    { name: 'inside the bottom', x: middleX, y: bottom - 6, page: true },
    { name: 'below the bottom', x: middleX, y: bottom + 6, page: false },
    { name: 'inside the left', x: bounds.x + 6, y: middleY, page: true },
    { name: 'left of the left', x: bounds.x - 6, y: middleY, page: false },
    { name: 'inside the right', x: right - 6, y: middleY, page: true },
    { name: 'right of the right', x: right + 6, y: middleY, page: false },
  ]
}

test(
  'the app core plays videos from its scheme, and places the pages of the browser panel, on macOS',
  { skip: !app || !video, timeout: 300_000 },
  async () => {
    const base = mkdtempSync(join(tmpdir(), 'vv-macos-'))
    const captures = process.env.VVORKFLOW_CAPTURES ?? base
    mkdirSync(captures, { recursive: true })
    const root = join(base, 'projects')
    const folder = join(root, 'media')
    mkdirSync(folder, { recursive: true })
    // The engine makes its own folder of endpoints in this one.
    mkdirSync(join(base, 'run'))
    copyFileSync(
      new URL('../fixtures/media/clip.webm', import.meta.url),
      join(folder, 'clip.webm'),
    )
    copyFileSync(video!, join(folder, 'long.webm'))
    copyFileSync(
      new URL('../fixtures/media/photo.jpg', import.meta.url),
      join(folder, 'photo.jpg'),
    )
    const hits: string[] = []
    writeFileSync(join(folder, 'notes.md'), '# media\n')

    const reports = new Map<string, unknown>()
    const states: { width: number; height: number; visibility: string }[] = []
    const released = new Set<string>()
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
      response.setHeader('Access-Control-Allow-Origin', '*')
      if (url.pathname.startsWith('/hit/')) {
        hits.push(url.pathname.slice(5))
        response.setHeader('Content-Type', 'text/javascript')
        response.end('export const remote = 1')
        return
      }
      if (url.pathname === '/report') {
        let body = ''
        request.on('data', (chunk: Buffer) => (body += chunk.toString()))
        request.on('end', () => {
          reports.set(url.searchParams.get('name') ?? '', JSON.parse(body))
          response.end()
        })
        return
      }
      if (url.pathname === '/go') {
        response.statusCode = released.has(url.searchParams.get('step') ?? '')
          ? 200
          : 404
        response.end()
        return
      }
      if (url.pathname === '/state') {
        states.push({
          width: Number(url.searchParams.get('width')),
          height: Number(url.searchParams.get('height')),
          visibility: url.searchParams.get('visibility') ?? '',
        })
        response.end()
        return
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.end(child)
    })
    server.on('upgrade', (request, socket) => {
      hits.push(String(request.url).slice(5))
      socket.destroy()
    })
    await new Promise<void>((resolve) =>
      server.listen(port, '127.0.0.1', resolve),
    )
    let appProcess: ChildProcess | undefined
    try {
      appProcess = spawn(app!, [folder], {
        env: {
          ...process.env,
          VVORKFLOW_ROOT: root,
          XDG_RUNTIME_DIR: join(base, 'run'),
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      const report = async <T>(name: string) => {
        await until(
          async () => {
            const error = reports.get('error')
            if (error) throw new Error(`The page failed: ${String(error)}`)
            return reports.has(name)
          },
          `the page tells ${name}`,
          170_000,
        )
        return reports.get(name) as T
      }

      const window = await report<Window>('window')
      print('macos', await report('probe'), hits)
      print('macos photo', await report('photo'), [])
      for (const [name, played] of [
        ['clip.webm', false],
        ['long.webm', true],
      ] as const) {
        const result = await report<{
          error?: string
          duration: number
          seeked: number
          played: number
        }>(name)
        assert.equal(result.error, undefined, `${name}: ${result.error}`)
        assert.ok(result.duration > 0, `${name}: ${JSON.stringify(result)}`)
        assert.ok(
          Math.abs(result.seeked - result.duration * 0.5) < 1,
          `${name} seeks: ${JSON.stringify(result)}`,
        )
        if (played)
          assert.ok(
            result.played > 0.5,
            `${name} plays: ${JSON.stringify(result)}`,
          )
      }

      const bounds = await report<Bounds>('page opened')
      await until(async () => {
        const state = states.at(-1)
        return (
          state?.visibility === 'visible' &&
          state.width === bounds.width &&
          state.height === bounds.height
        )
      }, 'the page has the size of its bounds, and shows').catch(
        (thrown: unknown) => {
          throw new Error(`${String(thrown)}: ${JSON.stringify(states.at(-1))}`)
        },
      )
      const check = (name: string, shown: boolean) => {
        const shot = capture(captures, window.devicePixelRatio, name)
        const origin = contentOrigin(shot)
        const wrong = edges(bounds)
          .map((point) => ({
            ...point,
            x: point.x + origin.x,
            y: point.y + origin.y,
          }))
          .map((point) => ({ ...point, color: shot.color(point.x, point.y) }))
          .filter(({ page, color }) =>
            page && shown ? !green(color) : !magenta(color),
          )
        assert.deepEqual(
          wrong,
          [],
          `${name}: the points with the wrong color, at a scale of ${shot.scale}, with the content at ${JSON.stringify(origin)} of ${JSON.stringify(window)}`,
        )
      }
      check('opened', true)
      released.add('opened')

      await report('page hidden')
      await until(
        async () => states.at(-1)?.visibility === 'hidden',
        'the page hides',
      )
      check('hidden', false)
      released.add('hidden')

      await report('page shown')
      await until(
        async () => states.at(-1)?.visibility === 'visible',
        'the page shows again',
      )
      check('shown', true)
      released.add('shown')
      await report('done')
    } finally {
      appProcess?.kill()
      // The engine of the app runs on as its own process, next to the app.
      spawnSync('pkill', [
        '-f',
        app!.replace(/vvorkflow-desktop$/, 'vvorkflow-server'),
      ])
      server.close()
    }
  },
)

// NSRunningApplication reads only the policy of this process. No input or
// accessibility permission is needed to check whether it has a Dock icon.
function activationPolicy(pid: number) {
  const result = spawnSync(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activationPolicy`,
    ],
    { encoding: 'utf8' },
  )
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

test(
  'workspace windows keep separate streams, reject duplicate claims and return from the tray',
  { skip: !app, timeout: 100_000 },
  async () => {
    const base = mkdtempSync('/tmp/vv-windows-')
    const root = join(base, 'projects')
    const folder = join(root, 'windows-check')
    mkdirSync(folder, { recursive: true })
    mkdirSync(join(base, 'run'))
    const reports = new Map<string, unknown>()
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
      response.setHeader('Access-Control-Allow-Origin', '*')
      if (url.pathname === '/go') {
        response.statusCode = reports.has(url.searchParams.get('step') ?? '')
          ? 200
          : 404
        response.end()
        return
      }
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        reports.set(url.searchParams.get('name') ?? '', JSON.parse(body))
        response.end()
      })
    })
    await new Promise<void>((resolve) =>
      server.listen(port, '127.0.0.1', resolve),
    )
    const launch = (path: string) =>
      spawn(app!, [path], {
        env: {
          PATH: process.env.PATH,
          HOME: base,
          VVORKFLOW_ROOT: root,
          XDG_RUNTIME_DIR: join(base, 'run'),
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      })
    const proc = launch(folder)
    let later: ChildProcess | undefined
    try {
      await until(
        async () => {
          const error = reports.get('error')
          if (error) throw new Error(String(error))
          if (proc.exitCode !== null) throw new Error('The app exited early.')
          return reports.get('windows-done') === true
        },
        'two native windows receive output',
        40_000,
      )
      assert.equal(reports.get('other-grouping'), 'machine')
      for (const end of ['first', 'second'])
        assert.equal(reports.get(end + '-received'), true)

      // Regular = 0, Accessory = 1. The first window destroys itself.
      const policy = (value: string) =>
        until(
          async () =>
            proc.exitCode === null && activationPolicy(proc.pid!) === value,
          `the original app has activation policy ${value}`,
          10_000,
        )
      await policy('0')
      reports.set('close-last', true)
      await policy('1')
      const next = join(root, 'tray-return')
      mkdirSync(next)
      later = launch(next)
      await until(
        async () => later?.exitCode === 0 && reports.has('tray-returned'),
        'the later start hands its window to the original app',
        15_000,
      )
      await policy('0')
      reports.set('stop-engine', true)
      await until(async () => reports.has('tray-stopped'), 'the engine stops')
    } finally {
      later?.kill()
      proc.kill()
      server.close()
      if (!reports.get('windows-done'))
        console.log('Window reports', Object.fromEntries(reports))
    }
  },
)
