import { describe, expect, it } from 'vitest'
import { commandKey, imeKey, primaryModifier } from '@/shared/lib'

describe('the IME guard', () => {
  it('takes a key of a composition and the first key that the IME takes', () => {
    expect(imeKey({ isComposing: true, keyCode: 13 })).toBe(true)
    expect(imeKey({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(imeKey({ keyCode: 229 })).toBe(true)
    expect(imeKey({ isComposing: false, keyCode: 13 })).toBe(false)
    expect(imeKey({})).toBe(false)
  })

  it('keeps a key of the IME from the commands', () => {
    // The tests run with no DOM: a key is the fields that the guard reads.
    const key = (fields: Partial<KeyboardEvent>) =>
      ({
        defaultPrevented: false,
        isComposing: false,
        keyCode: 0,
        repeat: false,
        ...fields,
      }) as KeyboardEvent
    expect(commandKey(key({ key: 'Enter' }))).toBe(true)
    expect(commandKey(key({ key: 'Enter', isComposing: true }))).toBe(false)
    expect(commandKey(key({ key: 'Process', keyCode: 229 }))).toBe(false)
  })
})

describe('the primary modifier', () => {
  const press = (metaKey: boolean, ctrlKey: boolean) => ({ metaKey, ctrlKey })

  it('is Command on macOS and Ctrl on the other systems', () => {
    expect(primaryModifier(press(true, false), true)).toBe(true)
    expect(primaryModifier(press(false, true), true)).toBe(false)
    expect(primaryModifier(press(false, true), false)).toBe(true)
    expect(primaryModifier(press(true, false), false)).toBe(false)
  })

  it('is alone only while the other one of the two is up', () => {
    expect(primaryModifier(press(true, true), true)).toBe(true)
    expect(primaryModifier(press(true, true), true, true)).toBe(false)
    expect(primaryModifier(press(true, true), false, true)).toBe(false)
    expect(primaryModifier(press(false, true), false, true)).toBe(true)
  })
})
