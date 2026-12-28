import { describe, expect, it } from 'vitest'
import { Nearness } from '../src/shared/markdown/markdown-preview/nearness'

/** A fake `IntersectionObserver`, which the test drives. */
interface Observer {
  margin?: string
  root?: Element | Document | null
  change: IntersectionObserverCallback
  watched: Set<Element>
}

function observers() {
  const made: Observer[] = []
  const create = (
    change: IntersectionObserverCallback,
    options: IntersectionObserverInit,
  ) => {
    const observer: Observer = {
      margin: options.rootMargin,
      root: options.root,
      change,
      watched: new Set(),
    }
    made.push(observer)
    return {
      observe: (element: Element) => void observer.watched.add(element),
      unobserve: (element: Element) => void observer.watched.delete(element),
      disconnect: () => observer.watched.clear(),
    }
  }
  return { made, create }
}

const at = (target: Element, isIntersecting: boolean) =>
  [{ target, isIntersecting }] as unknown as IntersectionObserverEntry[]

describe('the images of a Markdown preview', () => {
  it('become near within one height of the preview, far beyond three, and stop with the preview', () => {
    const { made, create } = observers()
    const nearness = new Nearness(create)
    const region = {} as Element
    const stop = nearness.attach(region)
    const image = {} as Element
    const changes: boolean[] = []
    const unwatch = nearness.watch(image, (near) => changes.push(near))
    const [near, far] = made
    expect([near?.margin, far?.margin]).toEqual(['100% 0px', '300% 0px'])
    expect(near?.root).toBe(region)
    const self = {} as IntersectionObserver

    // Between one and three heights away, the image stays as it is.
    near!.change(at(image, false), self)
    far!.change(at(image, true), self)
    expect(changes).toEqual([])
    near!.change(at(image, true), self)
    far!.change(at(image, false), self)
    expect(changes).toEqual([true, false])

    unwatch()
    near!.change(at(image, true), self)
    expect(changes).toEqual([true, false])
    expect(near!.watched.size).toBe(0)

    nearness.watch(image, (near) => changes.push(near))
    stop()
    expect(far!.watched.size).toBe(0)
    // A later watch, as after a remount, gets new observers.
    nearness.attach(region)
    nearness.watch(image, () => {})
    expect(made).toHaveLength(4)
  })
  it('keeps each image near with no IntersectionObserver', () => {
    const nearness = new Nearness(undefined)
    const changes: boolean[] = []
    nearness.watch({} as Element, (near) => changes.push(near))()
    expect(changes).toEqual([])
  })
})
