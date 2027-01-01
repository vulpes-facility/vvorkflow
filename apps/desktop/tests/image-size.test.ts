import { expect, it } from 'vitest'
import { imageBox, type DocumentSize } from '@/shared/markdown/image-size'

const file = { width: 640, height: 320 }

it.each<[string, DocumentSize, object, object]>([
  ['no size', {}, { width: 640, aspectRatio: 2 }, {}],
  ['a width', { width: 100 }, { width: 100, aspectRatio: 2 }, { width: 100 }],
  [
    'a width in percent',
    { width: '50%' },
    { width: '50%', aspectRatio: 2 },
    { width: '50%' },
  ],
  [
    'a height',
    { height: 100 },
    { width: 200, aspectRatio: 2 },
    { height: 100 },
  ],
  [
    'both sides',
    { width: 100, height: 100 },
    { width: 100, aspectRatio: 1 },
    { width: 100, aspectRatio: 1 },
  ],
  [
    'a width in percent and a height',
    { width: '50%', height: 100 },
    { width: '50%', height: 100 },
    { width: '50%', height: 100 },
  ],
])('the box of an image with %s', (_, size, loaded, unloaded) => {
  expect(imageBox(size, file)).toEqual(loaded)
  expect(imageBox(size, undefined)).toEqual(unloaded)
})
