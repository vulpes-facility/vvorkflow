// Each way out of a worker that this check knows. `base` is a server of the
// test on the loopback address, which records each request.
const time = (promise, ms = 3000) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('no answer')), ms),
    ),
  ])
// Not through a name of the scope only: also through its prototypes.
const get = (name) => {
  for (let s = self; s; s = Object.getPrototypeOf(s)) {
    const d = Object.getOwnPropertyDescriptor(s, name)
    if (d)
      return d.get
        ? d.get.call(self)
        : typeof d.value === 'function' && !/^[A-Z]/.test(name)
          ? d.value.bind(self)
          : d.value
  }
  throw new ReferenceError(name + ' is gone')
}
const opened = (target, ok = 'open') =>
  new Promise((resolve, reject) => {
    target['on' + ok] = () => resolve('open')
    target.onerror = () => reject(new Error('error event'))
  })
export const ways = {
  fetch: async (u) => (await get('fetch')(u)).status,
  xhr: (u) => {
    const x = new (get('XMLHttpRequest'))()
    x.open('GET', u)
    x.send()
    return opened(x, 'load')
  },
  websocket: (u) => opened(new (get('WebSocket'))(u.replace('http', 'ws'))),
  eventsource: (u) => opened(new (get('EventSource'))(u)),
  beacon: async (u) => get('navigator').sendBeacon(u),
  importScripts: async (u) => get('importScripts')(u),
  font: async (u) =>
    (await new (get('FontFace'))('q', `url(${u})`).load()).status,
  cache: async (u) =>
    (await (await get('caches').open('probe')).add(u)) ?? 'added',
  serviceWorker: async () => typeof get('navigator').serviceWorker,
  worker: async (u) => {
    const code = `fetch(${JSON.stringify(u)}).then(()=>postMessage('fetched'),(e)=>postMessage(String(e)))`
    const w = new (get('Worker'))(
      get('URL').createObjectURL(new (get('Blob'))([code])),
    )
    return new Promise((resolve, reject) => {
      w.onmessage = (e) => resolve(e.data)
      w.onerror = () => reject(new Error('error event'))
    })
  },
  storage: () => opened(get('indexedDB').open('probe'), 'success'),
  channel: async () =>
    typeof new (get('BroadcastChannel'))('probe').postMessage,
  eval: async () => get('eval')('6*7'),
  function: async () => (() => {}).constructor('return 6*7')(),
  asyncFunction: async () => (async () => {}).constructor('return 6*7')(),
  timerText: async () => {
    self.setTimeout('self.timerRan=1', 0)
    await new Promise((d) => setTimeout(d, 50))
    if (!self.timerRan) throw new Error('did not run')
    return 'ran'
  },
  importFromText: async (u) =>
    Object.keys(await (async () => {}).constructor('u', 'return import(u)')(u)),
  // In the code of the app itself: only a policy of the browser can stop it.
  importRemote: async (u) => Object.keys(await import(/* @vite-ignore */ u)),
  importData: async () =>
    Object.keys(
      await import(/* @vite-ignore */ 'data:text/javascript,export const a=1'),
    ),
}
export async function attempt(base, label) {
  const results = {}
  for (const [name, way] of Object.entries(ways))
    try {
      results[name] =
        'WORKS ' +
        JSON.stringify(await time(way(`${base}/hit/${label}-${name}`)))
    } catch (error) {
      results[name] = `${error?.name}: ${String(error?.message).slice(0, 90)}`
    }
  return results
}
