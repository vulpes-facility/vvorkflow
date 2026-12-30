// Leaves only the names of the language and of the message channel in the
// scope of the worker, before any other module of it runs.
const allowed = new Set(
  `Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date
  Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError
  SuppressedError DisposableStack AsyncDisposableStack globalThis JSON Math Intl ArrayBuffer Uint8Array
  Int8Array Uint16Array Int16Array Uint32Array Int32Array Float16Array Float32Array Float64Array
  Uint8ClampedArray BigUint64Array BigInt64Array DataView Map BigInt Set WeakMap WeakSet WeakRef
  FinalizationRegistry Proxy Reflect Iterator Temporal decodeURI decodeURIComponent encodeURI
  encodeURIComponent escape unescape isFinite isNaN
  self postMessage onmessage addEventListener removeEventListener dispatchEvent setTimeout clearTimeout
  queueMicrotask structuredClone performance console TextEncoder TextDecoder constructor`.split(
    /\s+/,
  ),
)
export const kept = []
export function lockDown() {
  // Text can no longer become code: `import()` is only in the code that the app ships.
  const refuse = function () {
    throw new EvalError('Code from text is off')
  }
  for (const sample of [
    function () {},
    async function () {},
    function* () {},
    async function* () {},
  ])
    Object.defineProperty(Object.getPrototypeOf(sample), 'constructor', {
      value: refuse,
      writable: false,
      configurable: false,
    })
  refuse.prototype = Function.prototype
  self.Function = refuse
  const timer = self.setTimeout.bind(self)
  Object.defineProperty(self, 'setTimeout', {
    value: (run, ms, ...rest) =>
      typeof run === 'function' ? timer(run, ms, ...rest) : refuse(),
  })
  for (
    let scope = self;
    scope && scope !== Object.prototype;
    scope = Object.getPrototypeOf(scope)
  )
    for (const name of Reflect.ownKeys(scope)) {
      if (typeof name !== 'string' || allowed.has(name)) continue
      if (Reflect.deleteProperty(scope, name)) continue
      try {
        Object.defineProperty(scope, name, { value: undefined })
      } catch {
        kept.push(name)
      }
    }
}
