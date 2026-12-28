/** The size of an image that loaded, in CSS pixels. */
export interface ImageSize {
  width: number
  height: number
}

type Observe = (
  change: IntersectionObserverCallback,
  options: IntersectionObserverInit,
) => Pick<IntersectionObserver, 'observe' | 'unobserve' | 'disconnect'>

const observe: Observe = (change, options) =>
  new IntersectionObserver(change, options)

/**
 * Tells each image of a preview whether it is near the visible part of the
 * scroll area of the preview. An image becomes near within one height of the
 * scroll area above or below it, and stops being near beyond three heights.
 * So only the images near the screen keep an element and their decoded
 * pixels, and a small scroll back and forth decodes nothing again. The size
 * of each image that loaded stays, so that the place of a far image keeps
 * that size. With no `IntersectionObserver`, each image stays near.
 */
export class Nearness {
  private root: Element | null = null
  private near?: ReturnType<Observe>
  private far?: ReturnType<Observe>
  private readonly watched = new Map<Element, (near: boolean) => void>()
  private readonly create?: Observe
  /** The size of each image URL that loaded. */
  readonly sizes = new Map<string, ImageSize>()

  constructor(
    create: Observe | undefined = typeof IntersectionObserver === 'undefined'
      ? undefined
      : observe,
  ) {
    this.create = create
  }

  /**
   * Takes the scroll area of the preview, before the images watch it, and
   * gives the function that stops each watch when the preview goes.
   */
  attach(root: Element | null): () => void {
    this.root = root
    return () => this.disconnect()
  }

  /** Calls `change` when `element` becomes near or far, until the return. */
  watch(element: Element, change: (near: boolean) => void): () => void {
    if (!this.create) return () => {}
    const tell =
      (near: boolean): IntersectionObserverCallback =>
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting === near)
            this.watched.get(entry.target)?.(near)
      }
    const { root } = this
    this.near ??= this.create(tell(true), { root, rootMargin: '100% 0px' })
    this.far ??= this.create(tell(false), { root, rootMargin: '300% 0px' })
    this.watched.set(element, change)
    this.near.observe(element)
    this.far.observe(element)
    return () => {
      this.watched.delete(element)
      this.near?.unobserve(element)
      this.far?.unobserve(element)
    }
  }

  private disconnect() {
    this.near?.disconnect()
    this.far?.disconnect()
    this.near = this.far = undefined
    this.watched.clear()
  }
}
