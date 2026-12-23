import { describe, expect, it } from 'vitest'
import { countText } from '../src/pages/workbench/model/match-count'
import {
  queryError,
  terminalFindKey,
} from '../src/pages/workbench/model/terminal-find'

const key = (
  key: string,
  modifiers: Partial<
    Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>
  > = {},
) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...modifiers,
})

// The keys of the find bar of a terminal (docs/architecture/terminals.md,
// "Find").
describe('the keys of the find bar of a terminal', () => {
  it.each(['windows', 'linux', 'macos'] as const)(
    'goes up with Enter and down with Shift+Enter, as Windows Terminal and VS Code, and closes with Escape on %s',
    (platform) => {
      expect(terminalFindKey(key('Enter'), platform)).toBe('previous')
      expect(terminalFindKey(key('Enter', { shiftKey: true }), platform)).toBe(
        'next',
      )
      expect(terminalFindKey(key('F3'), platform)).toBe('next')
      expect(terminalFindKey(key('F3', { shiftKey: true }), platform)).toBe(
        'previous',
      )
      expect(terminalFindKey(key('Escape'), platform)).toBe('close')
      expect(terminalFindKey(key('Enter', { altKey: true }), platform)).toBe(
        undefined,
      )
      expect(terminalFindKey(key('a'), platform)).toBe(undefined)
    },
  )

  it('takes the find keys of Terminal.app on macOS', () => {
    const command = { metaKey: true }
    expect(terminalFindKey(key('g', command), 'macos')).toBe('next')
    expect(
      terminalFindKey(key('G', { ...command, shiftKey: true }), 'macos'),
    ).toBe('previous')
    expect(terminalFindKey(key('f', command), 'macos')).toBe('find')
    expect(terminalFindKey(key('g', { ctrlKey: true }), 'macos')).toBe(
      undefined,
    )
  })

  it('takes the find keys of GNOME Terminal on Linux, and Ctrl+Shift+F on Windows and Linux', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    expect(terminalFindKey(key('G', shifted), 'linux')).toBe('next')
    expect(terminalFindKey(key('H', shifted), 'linux')).toBe('previous')
    expect(terminalFindKey(key('F', shifted), 'linux')).toBe('find')
    expect(terminalFindKey(key('F', shifted), 'windows')).toBe('find')
    // Ctrl+Shift+G stays the key of Source Control on Windows.
    expect(terminalFindKey(key('G', shifted), 'windows')).toBe(undefined)
    expect(terminalFindKey(key('f', { ctrlKey: true }), 'windows')).toBe(
      undefined,
    )
  })
})

describe('the query of the find of a terminal', () => {
  it('needs a regular expression only with the option', () => {
    expect(queryError('a(b', false)).toBeUndefined()
    expect(queryError('', true)).toBeUndefined()
    expect(queryError('case-\\d+', true)).toBeUndefined()
    expect(queryError('a(b', true)).toMatch(/./)
  })

  it('counts the matches as the find of the editor does', () => {
    expect(countText({ total: 3, current: 2, capped: false })).toBe('2 of 3')
    expect(countText({ total: 0, capped: false })).toBe('0')
    expect(countText({ total: 1000, current: 7, capped: true })).toBe(
      '7 of 1000+',
    )
    expect(countText({ total: 1000, capped: true })).toBe('1000+')
  })
})
