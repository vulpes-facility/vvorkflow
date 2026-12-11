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
  color(x: number, y: number): [number, number, number]
}

/**
 * Captures a rectangle of the screen, in points from the top left of the
 * main display, as a BMP file in `folder`.
 */
function capture(folder: string, area: Bounds, name: string): Capture {
  const file = join(folder, `${name}.bmp`)
  const made = spawnSync('screencapture', [
    '-x',
    '-t',
    'bmp',
    `-R${area.x},${area.y},${area.width},${area.height}`,
    file,
  ])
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
  const scale = width / area.width
  return {
    scale,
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
 * The top left of the web content in a capture of the window, in points:
 * the first row with magenta at the right of the window, and the first
 * column with magenta in the middle row, left of any page.
 */
function contentOrigin(shot: Capture, area: Bounds) {
  const right = area.width - 10
  let y = 0
  while (y < area.height && !magenta(shot.color(right, y))) y += 1
  const middle = y + (area.height - y) / 2
  let x = 0
  while (x < area.width && !magenta(shot.color(x, middle))) x += 1
  assert.ok(y < area.height && x < area.width, 'the capture shows the window')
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
    writeFileSync(join(folder, 'notes.md'), '# media\n')

    const reports = new Map<string, unknown>()
    const states: { width: number; height: number; visibility: string }[] = []
    const released = new Set<string>()
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
      response.setHeader('Access-Control-Allow-Origin', '*')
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
          60_000,
        )
        return reports.get(name) as T
      }

      const window = await report<Window>('window')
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

      // The capture takes the whole window; the web content starts where its
      // magenta starts, which is under the title bar only when the window
      // has one over no content.
      const area = {
        x: window.screenX,
        y: window.screenY,
        width: window.outerWidth,
        height: window.outerHeight,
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
        const shot = capture(captures, area, name)
        const origin = contentOrigin(shot, area)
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
