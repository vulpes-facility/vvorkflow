import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { LastFocus } from '../src/shared/ui/final-focus.ts'

// A full collection of the garbage, which Node gives with `--expose-gc`.
setFlagsFromString('--expose-gc')
const collectGarbage = runInNewContext('gc') as () => void

/** The chain that a heap snapshot finds from the content element of a closed editor. */
interface ContentElement {
  isConnected: boolean
  cmTile: { view: { state: { doc: { text: string } } } }
}

/**
 * Focuses the content element of an editor with a large document in
 * `focus`, then closes the editor: the page drops the element. Only `keep`
 * can keep it.
 *
 * @returns A weak reference to the document of the editor.
 */
function focusAndClose(focus: LastFocus<ContentElement>, keep?: object[]) {
  const doc = { text: 'x'.repeat(1 << 20) }
  const content: ContentElement = {
    isConnected: true,
    cmTile: { view: { state: { doc } } },
  }
  focus.remember(content)
  keep?.push(content)
  content.isConnected = false
  return new WeakRef(doc)
}

/** Ends the job of the weak references, then collects the garbage. */
async function collect() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  collectGarbage()
}

describe('the last element with the focus', () => {
  it('gives the element back while the page keeps it, until it forgets it', () => {
    const focus = new LastFocus<ContentElement>()
    expect(focus.remembers).toBe(false)
    expect(focus.recall()).toBeUndefined()
    const content: ContentElement = {
      isConnected: true,
      cmTile: { view: { state: { doc: { text: '' } } } },
    }
    focus.remember(content)
    expect(focus.remembers).toBe(true)
    expect(focus.recall()).toBe(content)
    focus.forget()
    expect(focus.remembers).toBe(false)
    expect(focus.recall()).toBeUndefined()
  })

  it('keeps no editor in memory after the editor closes', async () => {
    const focus = new LastFocus<ContentElement>()
    const doc = focusAndClose(focus)
    await collect()
    expect(doc.deref()).toBeUndefined()
    expect(focus.recall()).toBeUndefined()
    // The element had the focus and left the page.
    expect(focus.remembers).toBe(true)
  })

  it('finds the document of a closed editor that another reference keeps', async () => {
    const kept: object[] = []
    const doc = focusAndClose(new LastFocus<ContentElement>(), kept)
    await collect()
    expect(doc.deref()?.text.length).toBe(1 << 20)
    expect(kept).toHaveLength(1)
  })
})
