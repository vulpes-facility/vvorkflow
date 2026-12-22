// The probes of the echo path of the performance baseline
// (docs/conventions/performance.md, S4b). The generators write the count of
// the keys that they read in the title, as `vvperf <phase> k=<count>@<t>`.
// The engine probe is one more client of the engine of the run, on its local
// pipe, attached to the terminal of the generator: it sees each output when
// the engine sends it. The page probe (`PAGE_PROBE`) sees each batch of the
// stream when the page of the app receives it. Each probe records the time of
// the first output with each count, so a run tells where the echo waits: in
// the console, in the engine, on the way to the page, or in the terminal.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { enginePipes } from '../profile.ts'

/** Milliseconds since the epoch, with a fraction. */
const now = () => performance.timeOrigin + performance.now()

/** The protocol version of the engine of this commit. */
const PROTOCOL = (
  JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '../../../../crates/vvorkflow-protocol/schema/protocol.schema.json',
      ),
      'utf8',
    ),
  ) as { 'x-protocol-version': number }
)['x-protocol-version']

/** The title of an echo in the output, which BEL ends. */
// oxlint-disable-next-line no-control-regex
const ECHO = /\]0;vvperf [^\x07]* k=(\d+)@/g

/**
 * The times of the first output with each count of keys, from output in
 * parts: an echo can begin in one part and end in the next.
 */
export class Arrivals {
  readonly list: [number, number][] = []
  private tail = ''
  private last = 0

  take(text: string, at = now()) {
    const all = this.tail + text
    for (const match of all.matchAll(ECHO)) {
      const count = Number(match[1])
      if (count > this.last) {
        this.last = count
        this.list.push([at, count])
      }
    }
    this.tail = all.slice(-200)
  }
}

/** The time when output with at least each count of keys arrived. */
export function arrivalOf(list: [number, number][], keys: number): number[] {
  const times: number[] = []
  for (const [at, count] of list)
    while (times.length < Math.min(count, keys)) times.push(at)
  while (times.length < keys) times.push(NaN)
  return times
}

/**
 * A client of the engine of a run, with the WebSocket frames of the local
 * protocol (RFC 6455) on its named pipe. It sends text frames, reads the
 * answers, and takes each binary frame of the output into `arrivals`.
 */
export class EngineProbe {
  readonly arrivals = new Arrivals()
  private readonly answers = new Map<number, (value: unknown) => void>()
  private buffer: Buffer = Buffer.alloc(0)
  private message: Buffer[] = []
  private messageKind = 0
  private next = 1

  private readonly socket: Socket

  private constructor(socket: Socket) {
    this.socket = socket
  }

  /** Connects to the engine of the run in `base`, and says `hello`. */
  static async open(base: string): Promise<EngineProbe> {
    const [pipe] = enginePipes(base)
    if (!pipe) throw new Error('The run has no engine.')
    const socket = connect(pipe)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    const key = randomBytes(16).toString('base64')
    socket.write(
      `GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    let head = Buffer.alloc(0)
    const rest = await new Promise<Buffer>((resolve, reject) => {
      const read = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk])
        const end = head.indexOf('\r\n\r\n')
        if (end < 0) return
        socket.off('data', read)
        if (!/^HTTP\/1\.1 101 /.test(head.toString('latin1')))
          reject(new Error(`The engine refused: ${head.toString('latin1')}`))
        else resolve(head.subarray(end + 4))
      }
      socket.on('data', read)
      socket.once('error', reject)
    })
    const probe = new EngineProbe(socket)
    socket.on('data', (chunk: Buffer) => probe.read(chunk))
    socket.on('error', () => {})
    probe.read(rest)
    await probe.request('hello', { protocol: PROTOCOL })
    return probe
  }

  /** Sends a request, and waits for its answer. */
  request(method: string, params: object): Promise<unknown> {
    const id = this.next++
    this.send(1, Buffer.from(JSON.stringify({ id, method, params })))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`The engine did not answer ${method}.`)),
        10_000,
      )
      this.answers.set(id, (value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  }

  close() {
    this.socket.destroy()
  }

  /** Sends one masked frame, as each frame of a client is. */
  private send(kind: number, payload: Buffer) {
    const mask = randomBytes(4)
    const length = payload.length
    const head =
      length < 126
        ? Buffer.from([0x80 | kind, 0x80 | length])
        : length < 65_536
          ? Buffer.from([0x80 | kind, 0x80 | 126, length >> 8, length & 0xff])
          : Buffer.concat([
              Buffer.from([0x80 | kind, 0x80 | 127]),
              (() => {
                const size = Buffer.alloc(8)
                size.writeBigUInt64BE(BigInt(length))
                return size
              })(),
            ])
    const masked = Buffer.from(payload)
    for (let index = 0; index < masked.length; index++)
      masked[index] ^= mask[index % 4]
    this.socket.write(Buffer.concat([head, mask, masked]))
  }

  private read(chunk: Buffer) {
    const at = now()
    this.buffer = this.buffer.length
      ? Buffer.concat([this.buffer, chunk])
      : chunk
    for (;;) {
      if (this.buffer.length < 2) return
      const fin = (this.buffer[0] & 0x80) !== 0
      const kind = this.buffer[0] & 0x0f
      let length = this.buffer[1] & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      if (this.buffer.length < offset + length) return
      const payload = this.buffer.subarray(offset, offset + length)
      this.buffer = this.buffer.subarray(offset + length)
      if (kind === 9) this.send(10, payload)
      if (kind >= 8) continue
      if (kind !== 0) this.messageKind = kind
      this.message.push(payload)
      if (!fin) continue
      const data = Buffer.concat(this.message)
      this.message = []
      if (this.messageKind === 2)
        this.arrivals.take(data.toString('latin1'), at)
      else this.answer(data.toString('utf8'))
    }
  }

  private answer(text: string) {
    try {
      const message = JSON.parse(text) as {
        id?: number
        result?: unknown
        error?: unknown
      }
      if (message.id === undefined) return
      this.answers.get(message.id)?.(message.result ?? message.error)
      this.answers.delete(message.id)
    } catch {
      // An event of the engine.
    }
  }
}

/**
 * The page probe. Tauri keeps the callback of each channel of the page in
 * `__TAURI_INTERNALS__.callbacks`, so the probe wraps each callback there,
 * also the callback of the stream of the engine. While `__vvProbe` is true,
 * each batch of the stream goes through the same scan as the engine probe;
 * else the wrap passes it on at once.
 */
export const PAGE_PROBE = `(() => {
  if (window.__vvFrames) return true
  const callbacks = window.__TAURI_INTERNALS__?.callbacks
  if (!(callbacks instanceof Map)) return false
  const decoder = new TextDecoder('latin1')
  const state = { list: [], tail: '', last: 0 }
  window.__vvFrames = state
  window.__vvProbe = false
  window.__vvProbeReset = () => Object.assign(state, { list: [], tail: '', last: 0 })
  const scan = (data) => {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : data
    let bytes
    if (message instanceof ArrayBuffer) bytes = new Uint8Array(message)
    else if (ArrayBuffer.isView(message)) bytes = new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
    else if (Array.isArray(message) && typeof message[0] === 'number') bytes = Uint8Array.from(message)
    else return
    const at = performance.timeOrigin + performance.now()
    const all = state.tail + decoder.decode(bytes)
    for (const match of all.matchAll(${String(ECHO)})) {
      const count = Number(match[1])
      if (count > state.last) {
        state.last = count
        state.list.push([at, count])
      }
    }
    state.tail = all.slice(-200)
  }
  const wrap = (callback) => {
    if (typeof callback !== 'function' || callback.__vvProbe) return callback
    const wrapped = (data) => {
      if (window.__vvProbe) try { scan(data) } catch {}
      return callback(data)
    }
    wrapped.__vvProbe = true
    return wrapped
  }
  for (const [id, callback] of callbacks) Map.prototype.set.call(callbacks, id, wrap(callback))
  callbacks.set = function (id, callback) { return Map.prototype.set.call(this, id, wrap(callback)) }
  return true
})()`

/** One line of the input trace of the app core and the engine. */
export interface Traced {
  part: string
  at: number
  bytes: number
}

/** The end of the input trace in `file`: a place in it, in bytes. */
export const traceEnd = (file: string) =>
  existsSync(file) ? statSync(file).size : 0

/**
 * The lines of the input trace in `file` after the place `from`, from
 * `traceEnd`. A place in the file, and not a time, starts the lines, because
 * the app core and the engine write their times with their own clocks.
 */
export function readTrace(file: string, from: number): Traced[] {
  if (!existsSync(file)) return []
  return readFileSync(file)
    .subarray(from)
    .toString('utf8')
    .split('\n')
    .map((line) => line.split(' '))
    .filter((fields) => fields.length === 3)
    .map(([part, at, bytes]) => ({
      part,
      at: Number(at),
      bytes: Number(bytes),
    }))
}

/**
 * The time when each key reached a part of the input path: the first line
 * of that part whose bytes, with those before it, hold the key.
 */
export function tracedAt(
  trace: Traced[],
  part: string,
  sent: { text: string }[],
): number[] {
  const lines = trace.filter((line) => line.part === part)
  const times: number[] = []
  let needed = 0
  let have = 0
  let index = 0
  for (const key of sent) {
    needed += Buffer.byteLength(key.text)
    while (have < needed && index < lines.length) have += lines[index++].bytes
    times.push(have >= needed ? lines[index - 1].at : NaN)
  }
  return times
}
