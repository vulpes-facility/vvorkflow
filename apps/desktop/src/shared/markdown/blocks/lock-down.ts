// The first module of the block worker (`block-worker.ts`). It leaves only the
// names of the language and of the message channel in the scope of the worker,
// before a library runs there, so that a library has no way to the network, to
// a storage or to another worker, and cannot make code from text
// (docs/architecture/limits.md, "Security rules"). A name that is new in a
// later browser goes too, because the list has the names that stay.
//
// The content security policy of the worker closes the same ways, and
// `import()` of an address, which is not a name.
const kept = new Set(
  `Object Function Array Number parseFloat parseInt Infinity NaN undefined
  Boolean String Symbol Date Promise RegExp Error AggregateError EvalError
  RangeError ReferenceError SyntaxError TypeError URIError SuppressedError
  DisposableStack AsyncDisposableStack globalThis JSON Math Intl ArrayBuffer
  Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array
  Float16Array Float32Array Float64Array Uint8ClampedArray BigUint64Array
  BigInt64Array DataView Map BigInt Set WeakMap WeakSet WeakRef
  FinalizationRegistry Proxy Reflect Iterator Temporal decodeURI
  decodeURIComponent encodeURI encodeURIComponent escape unescape isFinite
  isNaN self postMessage onmessage addEventListener removeEventListener
  dispatchEvent setTimeout clearTimeout queueMicrotask structuredClone
  performance console TextEncoder TextDecoder constructor`.split(/\s+/),
)

function refuse(): never {
  throw new EvalError('A text cannot become code here.')
}

/** Ends each way to make a function from a text. */
function refuseCodeFromText(scope: object) {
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
  // `instanceof Function` stays true for each function.
  refuse.prototype = Function.prototype
  Object.defineProperty(scope, 'Function', { value: refuse })
  const timer = setTimeout.bind(scope)
  Object.defineProperty(scope, 'setTimeout', {
    value: (run: unknown, ...rest: [number?, ...unknown[]]) =>
      typeof run === 'function' ? timer(run as () => void, ...rest) : refuse(),
  })
}

/** Removes each name that does not stay from `scope` and its prototypes. */
function removeNames(scope: object) {
  let level: object | null = scope
  while (level && level !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(level)) {
      if (kept.has(name) || Reflect.deleteProperty(level, name)) continue
      // A fixed name has a number, such as `TEMPORARY`, or gets no value.
      Reflect.defineProperty(level, name, { value: undefined })
    }
    level = Object.getPrototypeOf(level) as object | null
  }
}

refuseCodeFromText(self)
removeNames(self)

/** Code that is not a file of the app, which the policy refuses. */
const elsewhere = 'data:text/javascript,'

/**
 * Whether the policy of the worker holds. The app core and the servers of Vite
 * send it with the script of the worker, and the worker renders nothing
 * without it, so that a change there cannot take it away unseen.
 */
export const policyHolds: Promise<boolean> = import(
  /* @vite-ignore */ elsewhere
).then(
  () => false,
  () => true,
)
