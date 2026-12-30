import { describe, expect, it } from 'vitest'
import { mathLetters } from '../src/shared/markdown/markdown-preview/math/math-letters'

describe('the letters of a formula', () => {
  it.each([
    ['bold', 'Az09', '𝐀𝐳𝟎𝟗'],
    ['bold', 'Γω', '𝚪𝛚'],
    ['italic', 'ah', '𝑎ℎ'],
    ['script', 'ABe', '𝒜ℬℯ'],
    ['fraktur', 'ACz', '𝔄ℭ𝔷'],
    ['double-struck', 'ARZ1', '𝔸ℝℤ𝟙'],
    ['sans-serif', 'Az9', '𝖠𝗓𝟫'],
    ['monospace', 'Az9', '𝙰𝚣𝟿'],
  ])('has the characters of Unicode for %s', (variant, text, letters) => {
    expect(mathLetters(text, variant)).toBe(letters)
  })

  it('leaves a character with no such form, and a style that is unknown', () => {
    expect(mathLetters('가+1', 'italic')).toBe('가+1')
    expect(mathLetters('abc', 'initial')).toBe('abc')
    expect(mathLetters('abc', 'toString')).toBe('abc')
  })
})
