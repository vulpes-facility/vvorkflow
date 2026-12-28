/**
 * The listeners of one kind of event. It calls them in the order that they
 * subscribed. A listener that subscribes during a call gets that call too,
 * and a listener that a call removes before its turn does not get it, as
 * with the iteration of a `Set`. One function subscribes only once.
 */
export interface Emitter<Args extends unknown[] = []> {
  /** Adds `listener`, and gives the end of the subscription. */
  readonly subscribe: (listener: (...args: Args) => void) => () => void
  /** Calls each listener with `args`. */
  readonly emit: (...args: Args) => void
  /** The number of the listeners. */
  readonly size: () => number
  /** Removes all the listeners. */
  readonly clear: () => void
}

export function createEmitter<Args extends unknown[] = []>(): Emitter<Args> {
  const listeners = new Set<(...args: Args) => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(...args) {
      for (const listener of listeners) listener(...args)
    },
    size: () => listeners.size,
    clear: () => listeners.clear(),
  }
}

/**
 * One value and the listeners of its changes, which React reads with
 * `useSyncExternalStore(store.subscribe, store.get)`. The value MUST NOT be
 * a function, because `set` calls a function with the last value.
 */
export interface Store<Value> {
  readonly get: () => Value
  /**
   * Sets the value, or the result of `next` with the last value, and tells
   * the listeners when it is another value by `Object.is`.
   */
  readonly set: (next: Value | ((last: Value) => Value)) => void
  readonly subscribe: (listener: () => void) => () => void
}

export function createStore<Value>(initial: Value): Store<Value> {
  let value = initial
  const changed = createEmitter()
  return {
    get: () => value,
    set(next) {
      const result =
        typeof next === 'function'
          ? (next as (last: Value) => Value)(value)
          : next
      if (Object.is(result, value)) return
      value = result
      changed.emit()
    },
    subscribe: changed.subscribe,
  }
}
