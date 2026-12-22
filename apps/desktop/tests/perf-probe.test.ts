import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Arrivals,
  arrivalOf,
  EngineProbe,
  PAGE_PROBE,
  readTrace,
  traceEnd,
  tracedAt,
} from '../e2e-app/perf/probe'

const echo = (count: number) => `\x1b]0;vvperf flood k=${count}@1.0\x07`

// The probes of the echo path of the performance baseline
// (docs/conventions/performance.md, S4b).
describe('the probes of the echo path', () => {
  const globals = globalThis as Record<string, unknown>
  afterEach(() => {
    delete globals.window
  })

  it('records the first output of each count, also across two parts', () => {
    const arrivals = new Arrivals()
    const title = echo(2)
    arrivals.take(`text ${echo(1)} more ${title.slice(0, 10)}`, 10)
    arrivals.take(`${title.slice(10)} ${echo(2)} ${echo(1)}`, 20)
    expect(arrivals.list).toEqual([
      [10, 1],
      [20, 2],
    ])
    // A count that skips a key gives that key the same time.
    expect(
      arrivalOf(
        [
          [5, 1],
          [9, 3],
        ],
        4,
      ),
    ).toEqual([5, 9, 9, NaN])
  })

  it('scans the stream of the page only while it is on', () => {
    const got: unknown[] = []
    const callbacks = new Map([[1, (data: unknown) => got.push(data)]])
    const window = {
      __TAURI_INTERNALS__: { callbacks },
    } as unknown as Record<string, unknown>
    globals.window = window
    // The probe is the source of a script of the page.
    // oxlint-disable-next-line no-eval
    expect(eval(PAGE_PROBE)).toBe(true)
    const batch = (count: number) => ({
      index: 0,
      message: new TextEncoder().encode(`out ${echo(count)}`).buffer,
    })
    callbacks.get(1)!(batch(1))
    ;(window.__vvProbeReset as () => void)()
    window.__vvProbe = true
    callbacks.get(1)!(batch(2))
    // A channel of later has the probe too.
    callbacks.set(2, (data: unknown) => got.push(data))
    callbacks.get(2)!(batch(3))
    const { list } = window.__vvFrames as { list: [number, number][] }
    expect(list.map(([, count]) => count)).toEqual([2, 3])
    expect(got).toHaveLength(3)
  })

  it.runIf(process.platform === 'win32')(
    'reads the answers and the output of an engine on its pipe',
    async () => {
      const base = mkdtempSync(join(tmpdir(), 'vv-probe-'))
      const pipe = `\\\\.\\pipe\\vv-probe-test-${process.pid}-${Date.now()}`
      const records = join(base, 'home', 'AppData', 'Local', 'vvorkflow')
      mkdirSync(records, { recursive: true })
      writeFileSync(join(records, 'engine-1.pipe'), `${pipe}\n1\n`)
      const frame = (kind: number, payload: Buffer) => {
        const head =
          payload.length < 126
            ? Buffer.from([0x80 | kind, payload.length])
            : Buffer.from([
                0x80 | kind,
                126,
                payload.length >> 8,
                payload.length & 0xff,
              ])
        return Buffer.concat([head, payload])
      }
      // Unmasks each frame of the client, and answers each request.
      const server = createServer((socket) => {
        let buffer: Buffer = Buffer.alloc(0)
        let open = false
        socket.on('data', (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk])
          if (!open) {
            const end = buffer.indexOf('\r\n\r\n')
            if (end < 0) return
            buffer = buffer.subarray(end + 4)
            open = true
            socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n')
          }
          while (buffer.length >= 6) {
            const length = buffer[1] & 0x7f
            if (buffer.length < 6 + length) return
            const mask = buffer.subarray(2, 6)
            const payload = Buffer.from(buffer.subarray(6, 6 + length))
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
            buffer = buffer.subarray(6 + length)
            const { id, method } = JSON.parse(payload.toString()) as {
              id: number
              method: string
            }
            if (method === 'session.list') {
              socket.write(
                frame(2, Buffer.from(`\x01${'a'.repeat(200)}${echo(1)}`)),
              )
              socket.write(
                frame(
                  1,
                  Buffer.from(JSON.stringify({ id, result: [{ id: 's1' }] })),
                ),
              )
            } else
              socket.write(
                frame(1, Buffer.from(JSON.stringify({ id, result: {} }))),
              )
          }
        })
      })
      await new Promise<void>((resolve) => server.listen(pipe, resolve))
      try {
        const probe = await EngineProbe.open(base)
        expect(await probe.request('session.list', {})).toEqual([{ id: 's1' }])
        expect(probe.arrivals.list.map(([, count]) => count)).toEqual([1])
        probe.close()
      } finally {
        server.close()
      }
    },
  )

  it('gives each key the time of the line of the input trace that holds it', () => {
    const folder = mkdtempSync(join(tmpdir(), 'vv-trace-'))
    const file = join(folder, 'input-trace.log')
    expect(readTrace(file, 0)).toEqual([])
    expect(traceEnd(file)).toBe(0)
    // The input of the command of the generator, with a later time than the
    // keys from another clock: the keys start at the end of the trace when
    // the generator starts, and not at a time.
    writeFileSync(file, 'app 50.0 9\nengine 51.0 9\n')
    const from = traceEnd(file)
    // Two keys that the page sent together, a Korean syllable of three
    // bytes, and a torn last line.
    appendFileSync(
      file,
      'app 10.0 2\nengine 11.5 1\nengine 12.0 1\napp 20.0 3\nengine 21.0 3\npty 22',
    )
    const trace = readTrace(file, from)
    expect(trace).toHaveLength(5)
    const sent = [{ text: 'a' }, { text: 'b' }, { text: '한' }, { text: 'c' }]
    expect(tracedAt(trace, 'app', sent)).toEqual([10, 10, 20, NaN])
    expect(tracedAt(trace, 'engine', sent)).toEqual([11.5, 12, 21, NaN])
    expect(tracedAt(trace, 'pty', sent)).toEqual([NaN, NaN, NaN, NaN])
  })
})
