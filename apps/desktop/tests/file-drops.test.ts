import { describe, expect, it } from 'vitest'
import { refuseFileDrops } from '../src/app/file-drops.ts'

// The app takes no files by a drop, so the webview never opens a file in the
// place of the app, and the editor never puts its text in a document
// (src/app/file-drops.ts).

/** A drag event with the types of its data. */
function drag(type: string, types: string[]) {
  const event = new Event(type, { cancelable: true, bubbles: true })
  const dataTransfer = { types, dropEffect: 'copy' }
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  return { event, dataTransfer }
}

describe('refuseFileDrops', () => {
  const target = new EventTarget()
  refuseFileDrops(target)

  it.each(['dragenter', 'dragover', 'drop'])(
    'refuses the %s of files before any part of the page sees it',
    (type) => {
      const { event, dataTransfer } = drag(type, ['Files'])
      target.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(event.cancelBubble).toBe(true)
      expect(dataTransfer.dropEffect).toBe('none')
    },
  )

  it('leaves each drag of the page itself, such as a text', () => {
    for (const types of [['text/plain'], []])
      for (const type of ['dragenter', 'dragover', 'drop']) {
        const { event, dataTransfer } = drag(type, types)
        target.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
        expect(event.cancelBubble).toBe(false)
        expect(dataTransfer.dropEffect).toBe('copy')
      }
  })
})
