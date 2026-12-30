const makers = {
  plain: () =>
    new Worker(new URL('./plain-worker.js', import.meta.url), {
      type: 'module',
    }),
  locked: () =>
    new Worker(new URL('./locked-worker.js', import.meta.url), {
      type: 'module',
    }),
  policy: () =>
    new Worker(new URL('./policy-worker.js', import.meta.url), {
      type: 'module',
    }),
  both: () =>
    new Worker(new URL('./both-worker.js', import.meta.url), {
      type: 'module',
    }),
}
const wait = (ms) => new Promise((d) => setTimeout(d, ms))
const ask = (worker, message, ms = 90_000) =>
  Promise.race([
    new Promise((resolve) => {
      worker.onmessage = (e) => resolve(e.data)
      worker.onerror = (e) =>
        resolve({ error: `worker error: ${e.message ?? e.type}` })
      worker.postMessage(message)
    }),
    wait(ms).then(() => ({ error: `no answer in ${ms} ms` })),
  ])
async function stop() {
  const worker = makers.plain()
  await ask(worker, { kind: 'chunk' })
  let longest = 0
  let last = performance.now()
  let ticks = 0
  const timer = setInterval(() => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
    ticks += 1
  }, 10)
  worker.postMessage({ kind: 'loop' })
  await wait(1500)
  const before = performance.now()
  worker.terminate()
  const terminate = performance.now() - before
  await wait(100)
  clearInterval(timer)
  const next = makers.plain()
  const again = await ask(next, { kind: 'chunk' }, 10_000)
  next.terminate()
  return {
    longestPause: Math.round(longest),
    ticks,
    terminate,
    again: again.chunk ?? again.error,
  }
}
const image = async (svg) => {
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  document.body.append(img)
  try {
    await img.decode()
    return `${img.naturalWidth}x${img.naturalHeight}`
  } catch (error) {
    return String(error)
  } finally {
    await wait(700)
    img.remove()
  }
}
const hostile = (u) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" onload="top.pwned=1;fetch('${u}-onload')"><script>top.pwned=1;fetch('${u}-script')</script><style>@import url(${u}-css);@font-face{font-family:q;src:url(${u}-font)}text{font-family:q}</style><image href="${u}-image" width="9" height="9"/><use href="${u}-use#a"/><rect width="9" height="9" fill="url(${u}-fill#a)"/><text y="50">x</text><foreignObject width="99" height="50"><img xmlns="http://www.w3.org/1999/xhtml" src="${u}-html"/></foreignObject></svg>`
function math() {
  const height = (inner) => {
    const box = document.createElement('div')
    box.append(
      document.createElementNS('http://www.w3.org/1998/Math/MathML', 'math'),
    )
    box.firstChild.innerHTML = inner
    document.body.append(box)
    const { height } = box.firstChild.getBoundingClientRect()
    box.remove()
    return Math.round(height)
  }
  return {
    letter: height('<mi>a</mi>'),
    fraction: height('<mfrac><mi>a</mi><mi>b</mi></mfrac>'),
    root: height('<msqrt><mfrac><mi>a</mi><mi>b</mi></mfrac></msqrt>'),
  }
}
// Nested math at the planned limits, and at twice the depth: each entry is the
// opening, the end, and the elements of one level.
const wraps = {
  msqrt: ['<msqrt>', '</msqrt>', 1],
  mroot: ['<mroot><mrow>', '</mrow><mn>3</mn></mroot>', 2],
  mrow: ['<mrow>', '</mrow>', 1],
  mpadded: ['<mpadded>', '</mpadded>', 1],
  munder: ['<munder>', '<mo>_</mo></munder>', 1],
  msup: ['<msup>', '<mi>b</mi></msup>', 1],
  mtable: ['<mtable><mtr><mtd>', '</mtd></mtr></mtable>', 3],
  mixed: ['<mrow><msqrt><munder>', '<mo>_</mo></munder></msqrt></mrow>', 3],
}
const fractions = (n) =>
  n
    ? `<mfrac><mrow>${fractions(n - 1)}</mrow><mrow>${fractions(n - 1)}</mrow></mfrac>`
    : '<mi>x</mi>'
function nested() {
  const time = (inner) => {
    const box = document.createElement('div')
    box.innerHTML = `<math display="block">${inner}</math>`
    const started = performance.now()
    document.body.append(box)
    box.getBoundingClientRect()
    const took = Math.round(performance.now() - started)
    box.remove()
    return took
  }
  const result = {}
  for (const depth of [40, 80])
    for (const [name, [open, end, size]] of Object.entries(wraps)) {
      const n = Math.floor(depth / size)
      result[`${name} ${depth}`] = time(
        open.repeat(n) + '<mi>x</mi>' + end.repeat(n),
      )
    }
  for (const n of [6, 8]) result[`fractions ${n}`] = time(fractions(n))
  for (const n of [8, 12, 14])
    result[`mfrac ${n}`] = time(
      '<mfrac>'.repeat(n) + '<mi>x</mi>' + '<mi>b</mi></mfrac>'.repeat(n),
    )
  return result
}
export async function run(base) {
  const result = {
    agent: navigator.userAgent,
    origin: location.origin,
    secure: isSecureContext,
  }
  for (const [name, make] of Object.entries(makers)) {
    const worker = make()
    result[name] = {
      chunk: await ask(worker, { kind: 'chunk' }, 15_000),
      attempt: await ask(worker, { kind: 'attempt', base, label: name }),
    }
    worker.terminate()
  }
  result.stop = await stop()
  result.svg = await image(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="9" height="9"/></svg>',
  )
  result.hostile = await image(hostile(`${base}/hit/svg`))
  result.pwned = globalThis.pwned ?? null
  result.math = math()
  result.nested = nested()
  // The control of the server: this request must arrive, or no result counts.
  result.loaded = performance
    .getEntriesByType('resource')
    .map((e) => e.name.replace(/.*\//, ''))
    .filter((n) => /worker/.test(n))
  return result
}
globalThis.vvProbe = run
