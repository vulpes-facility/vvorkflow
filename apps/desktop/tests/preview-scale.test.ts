import { expect, it } from 'vitest'
import { scaledType } from '../src/shared/markdown/markdown-preview/preview-scale'

// The type scale of a Markdown preview (docs/architecture/android.md,
// "Text size"). Without a document, the tokens read as their fallbacks.
it('multiplies each type size and gives line heights as ratios of the font sizes', () => {
  expect(scaledType(1)).toBeUndefined()
  const type = scaledType(1.25) as Record<string, string>
  for (const size of ['xs', 'sm', 'lg', 'xl', '2xl']) {
    expect(type[`--vv-text-${size}`]).toBe('17.5px')
    expect(Number(type[`--vv-leading-${size}`])).toBeCloseTo(1.4)
  }
})
